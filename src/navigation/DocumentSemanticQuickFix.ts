import { analyzeDocumentSemantics } from "../parser/DocumentSemanticAnalyzer.js";
import { normalizeName } from "../metadata/MetadataModels.js";
import { tokenizeSql } from "../parser/SqlTokenizer.js";
import {
  planDocumentSemanticRename,
  type DocumentSemanticRenameEdit,
} from "./DocumentSemanticRename.js";

export const DUPLICATE_ALIAS_DIAGNOSTIC_CODE = "QP1003";

export interface DocumentSemanticQuickFix {
  readonly title: string;
  readonly edits: readonly DocumentSemanticRenameEdit[];
}

const aliasBase = (name: string): string => {
  const sanitized = name.replace(/[^A-Za-z0-9_@$#]/gu, "");
  const trimmed = sanitized.replace(/^[^A-Za-z_]+/u, "");
  return trimmed.length > 0 ? trimmed : "alias";
};

const containsOffset = (
  range: { readonly start: number; readonly end: number },
  offset: number,
): boolean => range.start <= offset && offset < range.end;

/** Top-level keywords that end the ON condition of the declaring JOIN. */
const conditionTerminators = new Set([
  ";",
  "cross",
  "full",
  "group",
  "having",
  "inner",
  "join",
  "left",
  "order",
  "outer",
  "right",
  "union",
  "where",
]);

/**
 * Offset after which the declaring JOIN's ON condition no longer applies.
 *
 * Inside that condition a same-name reference is genuinely ambiguous: it may resolve
 * to the newly introduced source or to an earlier one. A Quick Fix must not guess.
 */
function shadowRegionStart(
  sql: string,
  declaration: { readonly start: number; readonly end: number },
): number | undefined {
  const tokens = tokenizeSql(sql);
  let index = tokens.findIndex((token) => token.start === declaration.start);
  if (index < 0) return undefined;
  let onIndex = -1;
  let depth = 0;
  for (; index < tokens.length; index++) {
    const token = tokens[index];
    if (token?.text === "(") depth++;
    else if (token?.text === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && token?.normalized === "on") {
      onIndex = index;
      break;
    }
  }
  if (onIndex < 0) return declaration.end;
  depth = 0;
  for (index = onIndex + 1; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) break;
    if (token.text === "(") depth++;
    else if (token.text === ")") {
      if (depth === 0) return token.start;
      depth--;
    } else if (depth === 0 && conditionTerminators.has(token.normalized))
      return token.start;
  }
  return tokens.at(-1)?.end;
}

/**
 * Resolves the positional references that the additional duplicate declaration
 * shadows.
 *
 * A duplicate alias makes reference binding ambiguous, so the canonical symbol index
 * cannot attribute occurrences to either declaration. A Quick Fix must not rename the
 * declaration alone, because every same-name reference would then silently bind to the
 * first declaration. The fix therefore claims only references that appear after the
 * declaring JOIN's ON condition, where the additional alias is unambiguously the
 * visible binding.
 */
function shadowedReferenceRanges(
  sql: string,
  declaration: { readonly start: number; readonly end: number },
  name: string,
  scope: { readonly start: number; readonly end: number },
  shadowedUntil: number,
): readonly { readonly start: number; readonly end: number }[] {
  const normalized = normalizeName(name);
  const tokens = tokenizeSql(sql);
  const ranges: { readonly start: number; readonly end: number }[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token?.kind !== "identifier" || token.normalized !== normalized)
      continue;
    if (!containsOffset(scope, token.start)) continue;
    if (token.start < declaration.end || token.start >= shadowedUntil) continue;
    // Only a qualifier reference (`alias.Column`) belongs to the alias.
    if (tokens[index + 1]?.text !== ".") continue;
    if (tokens[index - 1]?.text === ".") continue;
    ranges.push({ start: token.start, end: token.end });
  }
  return ranges;
}

/**
 * Builds the native Quick Fix for a `QP1003` duplicate-alias diagnostic.
 *
 * The fix renames the additional alias declaration together with the references it
 * shadows, so the resulting statement keeps the intended member resolution and the
 * first declaration stays untouched.
 */
export function planDuplicateAliasQuickFix(
  sql: string,
  range: { readonly start: number; readonly end: number },
): DocumentSemanticQuickFix | undefined {
  if (range.start < 0 || range.end > sql.length || range.end <= range.start)
    return undefined;
  const model = analyzeDocumentSemantics(sql, range.start);
  const scope = [...model.queryScopes]
    .filter((candidate) => containsOffset(candidate.range, range.start))
    .sort(
      (left, right) =>
        left.range.end -
        left.range.start -
        (right.range.end - right.range.start),
    )[0];
  if (!scope) return undefined;
  const declaration = scope.localRowSources.find(
    (binding) =>
      binding.explicitAlias &&
      binding.aliasDeclaration !== undefined &&
      binding.aliasDeclaration.start === range.start &&
      binding.aliasDeclaration.end === range.end,
  );
  if (!declaration?.aliasDeclaration) return undefined;

  const sameName = scope.localRowSources
    .filter(
      (binding) =>
        binding.explicitAlias &&
        binding.aliasDeclaration !== undefined &&
        normalizeName(binding.qualifier) ===
          normalizeName(declaration.qualifier),
    )
    .map((binding) => binding.aliasDeclaration)
    .filter(
      (
        candidate,
      ): candidate is { readonly start: number; readonly end: number } =>
        candidate !== undefined,
    )
    .sort((left, right) => left.start - right.start);
  const position = sameName.findIndex(
    (candidate) => candidate.start === declaration.aliasDeclaration?.start,
  );
  const next = sameName[position + 1];

  const symbol = model.documentLocalSymbols.symbols.find(
    (candidate) =>
      candidate.kind === "rowSourceAlias" &&
      candidate.declaration.start === declaration.aliasDeclaration?.start,
  );
  if (!symbol) return undefined;

  // A name already used as a qualifier anywhere in the scope is never proposed,
  // even when no declaration owns it yet.
  const taken = new Set(
    tokenizeSql(sql)
      .filter(
        (token, index, tokens) =>
          token.kind === "identifier" &&
          tokens[index + 1]?.text === "." &&
          containsOffset(scope.range, token.start),
      )
      .map((token) => token.normalized),
  );
  const base = aliasBase(symbol.name);
  for (let suffix = 2; suffix <= 20; suffix++) {
    const candidate = `${base}${String(suffix)}`;
    if (taken.has(normalizeName(candidate))) continue;
    const plan = planDocumentSemanticRename(
      sql,
      model.documentLocalSymbols,
      symbol,
      candidate,
    );
    if (!plan.ok) continue;
    const shadowStart = shadowRegionStart(sql, symbol.declaration);
    if (shadowStart === undefined) return undefined;
    // Inside the declaring JOIN's ON condition a same-name reference may resolve to
    // either source. Renaming it would be a guess, so no fix is offered at all.
    if (
      tokenizeSql(sql).some(
        (token, index, tokens) =>
          token.kind === "identifier" &&
          token.normalized === symbol.normalizedName &&
          tokens[index + 1]?.text === "." &&
          tokens[index - 1]?.text !== "." &&
          token.start >= symbol.declaration.end &&
          token.start < shadowStart,
      )
    )
      return undefined;
    const shadowed = shadowedReferenceRanges(
      sql,
      { start: shadowStart, end: shadowStart },
      symbol.name,
      scope.range,
      next?.start ?? scope.range.end,
    );
    return {
      title: `Rename alias to '${candidate}'`,
      edits: [
        { range: symbol.declaration, text: candidate },
        ...shadowed.map((reference) => ({ range: reference, text: candidate })),
      ],
    };
  }
  return undefined;
}
