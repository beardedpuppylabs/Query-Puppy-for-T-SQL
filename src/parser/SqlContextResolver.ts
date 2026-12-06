import {
  resolveDocumentSymbols,
  type DocumentSymbols,
  type SourceReference,
} from "./DocumentSymbols.js";
import { tokenizeSql, type SqlToken } from "./SqlTokenizer.js";
import { statementTokenRangeAtCursor } from "./StatementBoundary.js";
import {
  resolveRowSourceCompletionPhase,
  type RowSourceCompletionPhase,
} from "./RowSourceCompletionPhase.js";

export type SqlContextKind =
  | "rowSource"
  | "dmlTarget"
  | "execute"
  | "expression"
  | "member"
  | "qualified"
  | "schema"
  | "unsupported";
export interface IdentifierQualifier {
  readonly parts: readonly string[];
  readonly database?: string;
  readonly schema?: string;
  readonly doubleDot: boolean;
  readonly unsupported: boolean;
}
export interface SqlCompletionContext {
  readonly kind: SqlContextKind;
  readonly baseKind: "rowSource" | "dmlTarget" | "execute" | "expression";
  readonly search: string;
  readonly replacementStart: number;
  readonly qualifier?: IdentifierQualifier;
  readonly aliasSource?: SourceReference;
  readonly symbols: DocumentSymbols;
  readonly sql: string;
  readonly cursor: number;
  readonly rowSourcePhase?: RowSourceCompletionPhase;
}

const isReferenceToken = (token: SqlToken | undefined): boolean =>
  token?.kind === "identifier" ||
  token?.kind === "variable" ||
  token?.kind === "temp" ||
  token?.text === ".";

export function resolveSqlContext(
  sql: string,
  cursor = sql.length,
): SqlCompletionContext {
  const prefix = sql.slice(0, cursor);
  const allTokens = tokenizeSql(sql);
  const statement = statementTokenRangeAtCursor(allTokens, cursor);
  const tokens = allTokens
    .slice(statement.start, statement.end)
    .filter((token) => token.start < prefix.length);
  const symbols = resolveDocumentSymbols(
    allTokens.slice(statement.start, statement.end),
    cursor,
  );
  const last = tokens.at(-1);
  const hasSearch = Boolean(
    last &&
    (last.kind === "identifier" ||
      last.kind === "variable" ||
      last.kind === "temp") &&
    last.end === cursor,
  );
  const search = hasSearch && last ? last.text : "";
  const replacementStart = hasSearch && last ? last.start : cursor;
  const rowSourcePhase = resolveRowSourceCompletionPhase(sql, cursor);
  const common = {
    search,
    replacementStart,
    symbols,
    sql,
    cursor,
    ...(rowSourcePhase ? { rowSourcePhase } : {}),
  };

  // A completed ON keyword starts an expression even before trailing whitespace is typed.
  // It is syntax, never a replacement/filter fragment.
  if (
    last?.normalized === "on" &&
    sql.slice(last.end, cursor).trim().length === 0
  )
    return {
      kind: "expression",
      baseKind: "expression",
      search: "",
      replacementStart: cursor,
      symbols,
      sql,
      cursor,
    };

  let tailStart = tokens.length;
  if (last?.end === cursor)
    while (tailStart > 0 && isReferenceToken(tokens[tailStart - 1])) {
      const previous = tokens[tailStart - 1];
      const current = tokens[tailStart];
      if (current && current.text !== "." && previous?.text !== ".") break;
      tailStart--;
    }
  const tail = tokens.slice(tailStart);
  const parts = referenceParts(tail);
  const baseKind = resolveBaseKind(tokens.slice(0, tailStart));
  if (parts.length > 1) {
    const unsupported = parts.length > 3;
    const doubleDot = parts.length === 3 && parts[1] === "";
    const qualifier: IdentifierQualifier = {
      parts,
      ...(parts.length === 3 ? { database: parts[0] } : {}),
      ...(parts.length === 3 ? { schema: doubleDot ? "dbo" : parts[1] } : {}),
      doubleDot,
      unsupported,
    };
    if (unsupported)
      return {
        kind: "unsupported",
        baseKind,
        ...common,
        qualifier,
        symbols,
      };
    if (parts.length === 2) {
      const aliasSource = symbols.aliases.get((parts[0] ?? "").toLowerCase());
      if (aliasSource)
        return {
          kind: "member",
          baseKind,
          ...common,
          qualifier,
          aliasSource,
          symbols,
        };
    }
    return {
      kind: "qualified",
      baseKind,
      ...common,
      qualifier,
      symbols,
    };
  }
  return { kind: baseKind, baseKind, ...common };
}

function referenceParts(tokens: readonly SqlToken[]): string[] {
  if (tokens.length === 0) return [];
  const parts: string[] = [];
  let current = "";
  for (const token of tokens) {
    if (token.text === ".") {
      parts.push(current);
      current = "";
    } else current = token.text;
  }
  parts.push(current);
  return parts;
}

/** Keywords that introduce a row source, including the MERGE source list. */
const rowSourceIntroducers = new Set(["from", "join", "apply", "using"]);

/**
 * Clause keywords that end a row-source list and start an expression.
 *
 * The list is deliberately explicit: an unrecognized word is treated as an ordinary
 * identifier so an incomplete statement never flips a row-source position into an
 * expression position (or the reverse) by accident.
 */
const expressionKeywords = new Set([
  "select",
  "where",
  "having",
  "on",
  "set",
  "values",
  "output",
  "into",
  "option",
  "offset",
  "for",
  "window",
  "when",
  "then",
  "by",
  "group",
  "order",
  "union",
  "intersect",
  "except",
  "return",
  "print",
  "if",
  "while",
  "else",
  "case",
]);

interface TokenDepths {
  readonly depths: readonly number[];
  /** Parenthesis depth at the cursor, clamped so stray `)` cannot go negative. */
  readonly end: number;
}

const tokenDepths = (tokens: readonly SqlToken[]): TokenDepths => {
  let depth = 0;
  const depths: number[] = [];
  for (const token of tokens) {
    depths.push(depth);
    if (token.text === "(") depth++;
    else if (token.text === ")" && depth > 0) depth--;
  }
  return { depths, end: depth };
};

/**
 * Resolves the completion domain of the statement prefix before the typed reference.
 *
 * The governing clause is found by scanning the whole prefix at the cursor's own
 * parenthesis depth instead of a fixed token window, so `GROUP BY`, `HAVING`,
 * `OPTION`, `OFFSET`, `FOR`, and window clauses keep their expression domain no
 * matter how much SQL precedes them.
 */
function resolveBaseKind(
  tokens: readonly SqlToken[],
): "rowSource" | "dmlTarget" | "execute" | "expression" {
  const significant = tokens.at(-1);
  const previous = tokens.at(-2);
  if (
    significant?.normalized === "exec" ||
    significant?.normalized === "execute"
  )
    return "execute";
  if (significant?.normalized === "update") return "dmlTarget";
  if (significant?.normalized === "into" && previous?.normalized === "insert")
    return "dmlTarget";
  if (significant?.normalized === "from" && previous?.normalized === "delete")
    return "dmlTarget";
  const { depths, end } = tokenDepths(tokens);
  for (let index = tokens.length - 1; index >= 0; index--) {
    if ((depths[index] ?? 0) !== end) continue;
    const word = tokens[index]?.normalized ?? "";
    if (rowSourceIntroducers.has(word)) return "rowSource";
    if (expressionKeywords.has(word)) return "expression";
  }
  // Inside parentheses with no governing clause yet: a derived table or APPLY
  // argument is still a source position, so keep resolving catalog objects.
  for (let depth = end - 1; depth >= 0; depth--) {
    let open = -1;
    for (let index = tokens.length - 1; index >= 0; index--)
      if (tokens[index]?.text === "(" && depths[index] === depth) {
        open = index;
        break;
      }
    if (open < 0) continue;
    if (rowSourceIntroducers.has(tokens[open - 1]?.normalized ?? ""))
      return "rowSource";
    break;
  }
  return "expression";
}
