import {
  scanFormattingSql,
  type FormattingToken,
  type SourceSpan,
} from "./LosslessSqlScanner.js";
import {
  prepareFormattingDocument,
  selectExactFormattingUnit,
  type FormattingPreparationResult,
} from "./FormattingPreparation.js";
import { validateFormattingOutput } from "./OutputPreservationGuard.js";

export const DEFAULT_FORMATTING_INDENT_WIDTH = 4;

export interface SqlFormattingEngineOptions {
  readonly indentWidth?: number;
}

export type SqlFormattingEngineResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

export interface SqlFormattingEdit {
  readonly range: SourceSpan;
  readonly text: string;
}

export interface SkippedFormattingUnit {
  readonly range: SourceSpan;
  readonly reason: string;
}

export type SqlFormattingDocumentResult =
  | {
      readonly ok: true;
      readonly source: string;
      readonly edits: readonly SqlFormattingEdit[];
      readonly skipped: readonly SkippedFormattingUnit[];
    }
  | { readonly ok: false; readonly reason: string };

const lower = (token: FormattingToken): string =>
  token.text.toLocaleLowerCase("en-US");

const clauseWords = new Set([
  "delete",
  "except",
  "from",
  "having",
  "insert",
  "intersect",
  "join",
  "on",
  "output",
  "select",
  "set",
  "union",
  "update",
  "values",
  "where",
]);

const joinModifiers = new Set(["cross", "full", "inner", "left", "right"]);

/** Words after which `(` is preceded by a space instead of reading as a call. */
const spaceBeforeParenWords = new Set([
  "all",
  "and",
  "any",
  "apply",
  "as",
  "begin",
  "between",
  "by",
  "case",
  "cross",
  "current",
  "declare",
  "delete",
  "distinct",
  "else",
  "end",
  "except",
  "exec",
  "execute",
  "exists",
  "following",
  "from",
  "full",
  "go",
  "group",
  "having",
  "if",
  "in",
  "inner",
  "insert",
  "intersect",
  "into",
  "is",
  "join",
  "left",
  "like",
  "not",
  "null",
  "of",
  "on",
  "or",
  "order",
  "outer",
  "output",
  "over",
  "partition",
  "preceding",
  "print",
  "range",
  "return",
  "right",
  "row",
  "rows",
  "select",
  "set",
  "some",
  "then",
  "throw",
  "top",
  "unbounded",
  "union",
  "update",
  "use",
  "values",
  "when",
  "where",
  "while",
  "with",
]);

const unaryPrecedingWords = new Set([
  "and",
  "as",
  "by",
  "case",
  "else",
  "in",
  "is",
  "not",
  "on",
  "or",
  "return",
  "select",
  "set",
  "then",
  "values",
  "when",
  "where",
]);

const unaryOperators = new Set(["+", "-", "~"]);
const noSpaceBeforePunctuation = new Set([".", ",", ";", ")"]);
const noSpaceAfterPunctuation = new Set(["(", "."]);

const significantTokens = (
  tokens: readonly FormattingToken[],
): readonly FormattingToken[] =>
  tokens.filter((token) => token.kind !== "whitespace");

const tokenDepths = (tokens: readonly FormattingToken[]): readonly number[] => {
  const depths: number[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === "punctuation" && token.text === ")")
      depth = Math.max(0, depth - 1);
    depths.push(depth);
    if (token.kind === "punctuation" && token.text === "(") depth++;
  }
  return depths;
};

const isClauseStart = (
  tokens: readonly FormattingToken[],
  index: number,
): boolean => {
  const token = tokens[index];
  if (token?.kind !== "word") return false;
  const word = lower(token);
  const previous = tokens[index - 1];
  const next = tokens[index + 1];
  const previousWord = previous?.kind === "word" ? lower(previous) : undefined;
  const nextWord = next?.kind === "word" ? lower(next) : undefined;

  if (joinModifiers.has(word))
    return nextWord === "join" || nextWord === "outer";
  if (word === "outer") return nextWord === "apply";
  if (word === "apply")
    return previousWord !== "cross" && previousWord !== "outer";
  if (word === "join")
    return previousWord === undefined || !joinModifiers.has(previousWord);
  if (word === "with") return next?.text !== "(";
  if (word === "group" || word === "order") return nextWord === "by";
  if (word === "from") return previousWord !== "delete";
  return clauseWords.has(word);
};

const isUnaryOperator = (
  tokens: readonly FormattingToken[],
  index: number,
): boolean => {
  const token = tokens[index];
  if (token?.kind !== "operator" || !unaryOperators.has(token.text))
    return false;
  const previous = tokens[index - 1];
  if (!previous) return true;
  if (previous.kind === "operator") return true;
  if (previous.kind === "punctuation")
    return previous.text === "(" || previous.text === ",";
  if (previous.kind === "word") return unaryPrecedingWords.has(lower(previous));
  return false;
};

const needsSpace = (
  tokens: readonly FormattingToken[],
  index: number,
): boolean => {
  const previous = tokens[index - 1];
  const current = tokens[index];
  if (!previous || !current) return false;
  if (previous.kind === "lineComment") return false;
  if (
    current.kind === "punctuation" &&
    noSpaceBeforePunctuation.has(current.text)
  )
    return false;
  if (
    previous.kind === "punctuation" &&
    noSpaceAfterPunctuation.has(previous.text)
  )
    return false;
  if (current.text === "::" || previous.text === "::") return false;
  if (current.kind === "punctuation" && current.text === "(") {
    if (previous.kind === "word")
      return spaceBeforeParenWords.has(lower(previous));
    if (previous.kind === "punctuation")
      return previous.text === ")" || previous.text === "]";
    return false;
  }
  if (isUnaryOperator(tokens, index)) return false;
  if (isUnaryOperator(tokens, index - 1)) return false;
  if (current.kind === "operator" || previous.kind === "operator") return true;
  return true;
};

/**
 * Formats one already-prepared unit using only whitespace changes.
 *
 * Every non-whitespace token text is re-emitted verbatim, so token spelling, order,
 * comments, protected text, and terminators cannot change. Line-comment attachment
 * and block-comment line adjacency are preserved by construction.
 */
export function formatFormattingUnit(
  unitText: string,
  options: SqlFormattingEngineOptions = {},
): SqlFormattingEngineResult {
  const indentWidth = options.indentWidth ?? DEFAULT_FORMATTING_INDENT_WIDTH;
  if (!Number.isInteger(indentWidth) || indentWidth < 1 || indentWidth > 16)
    return { ok: false, reason: "unsupported indentation width" };

  const scan = scanFormattingSql(unitText);
  if (!scan.ok) return { ok: false, reason: scan.error.reason };
  const tokens = significantTokens(scan.tokens);
  if (tokens.length === 0) return { ok: true, text: unitText };

  const depths = tokenDepths(tokens);
  const eol = unitText.includes("\r\n") ? "\r\n" : "\n";
  const gapNewlines = (index: number): number => {
    const previous = tokens[index - 1];
    const current = tokens[index];
    if (!previous || !current) return 0;
    const gap = unitText.slice(previous.end, current.start);
    return (gap.match(/\n/g) ?? []).length;
  };
  const breakBefore = (index: number): boolean => {
    const previous = tokens[index - 1];
    const current = tokens[index];
    if (!previous || !current) return false;
    if (previous.kind === "lineComment") return true;
    const newlines = gapNewlines(index);
    // Block-comment line adjacency must not change, or the output guard rejects it.
    if (previous.kind === "blockComment" && newlines === 0) return false;
    if (current.kind === "lineComment") return newlines > 0;
    if (isClauseStart(tokens, index) && depths[index] === 0) return true;
    return newlines > 0;
  };

  let text = "";
  let atLineStart = true;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) continue;
    if (index > 0 && breakBefore(index)) {
      const newlines = Math.min(Math.max(gapNewlines(index), 1), 2);
      text += eol.repeat(newlines);
      atLineStart = true;
    } else if (index > 0 && !atLineStart && needsSpace(tokens, index)) {
      text += " ";
    }
    if (atLineStart) {
      text += " ".repeat(indentWidth * (depths[index] ?? 0));
      atLineStart = false;
    }
    text += token.text;
  }
  return { ok: true, text };
}

const formatPreparedUnit = (
  unitText: string,
  options: SqlFormattingEngineOptions,
): SqlFormattingEngineResult => {
  const formatted = formatFormattingUnit(unitText, options);
  if (!formatted.ok) return formatted;
  const guard = validateFormattingOutput(unitText, formatted.text);
  if (!guard.ok) return { ok: false, reason: guard.reason };
  return formatted;
};

/** Formats every prepared supported unit of one document and keeps declined regions. */
export function formatFormattingDocument(
  source: string,
  options: SqlFormattingEngineOptions = {},
): SqlFormattingDocumentResult {
  const preparation = prepareFormattingDocument(source);
  if (!preparation.ok) return { ok: false, reason: preparation.reason };
  const edits: SqlFormattingEdit[] = [];
  const skipped: SkippedFormattingUnit[] = [];
  for (const unit of preparation.units) {
    const formatted = formatPreparedUnit(unit.text, options);
    if (!formatted.ok) {
      skipped.push({ range: unit.range, reason: formatted.reason });
      continue;
    }
    if (formatted.text === unit.text) continue;
    edits.push({ range: unit.range, text: formatted.text });
  }
  return { ok: true, source, edits, skipped };
}

/** Formats exactly one prepared supported unit and nothing else. */
export function formatFormattingRange(
  source: string,
  range: SourceSpan,
  options: SqlFormattingEngineOptions = {},
): SqlFormattingDocumentResult {
  const preparation: FormattingPreparationResult =
    prepareFormattingDocument(source);
  const selection = selectExactFormattingUnit(preparation, range);
  if (!selection.ok) return { ok: false, reason: selection.reason };
  const formatted = formatPreparedUnit(selection.unit.text, options);
  if (!formatted.ok) return { ok: false, reason: formatted.reason };
  return {
    ok: true,
    source,
    edits:
      formatted.text === selection.unit.text
        ? []
        : [{ range: selection.unit.range, text: formatted.text }],
    skipped: [],
  };
}
