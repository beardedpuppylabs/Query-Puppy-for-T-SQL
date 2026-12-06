import {
  semanticOccurrencesForSymbol,
  type DocumentSemanticSymbol,
  type DocumentSemanticSymbolIndex,
  type DocumentSemanticSymbolKind,
} from "../parser/DocumentSemanticSymbols.js";

export interface DocumentSemanticRenameEdit {
  readonly range: { readonly start: number; readonly end: number };
  readonly text: string;
}

export type DocumentSemanticRenamePlan =
  | {
      readonly ok: true;
      readonly placeholder: string;
      readonly edits: readonly DocumentSemanticRenameEdit[];
    }
  | { readonly ok: false; readonly reason: string };

const plainIdentifier = /^[A-Za-z_][A-Za-z0-9_@$#]*$/;
const variableName = /^@[A-Za-z_][A-Za-z0-9_@$#]*$/;
const tempTableName = /^#{1,2}[A-Za-z_][A-Za-z0-9_@$#]*$/;

const normalized = (name: string): string => name.toLocaleLowerCase("en-US");

const isDelimitedDeclaration = (
  sql: string,
  declaration: { readonly start: number; readonly end: number },
): boolean => {
  const first = sql[declaration.start];
  const last = sql[declaration.end - 1];
  return (first === "[" && last === "]") || (first === '"' && last === '"');
};

const delimited = (name: string): string => `[${name.replaceAll("]", "]]")}]`;

/**
 * Validates a new document-local symbol name.
 *
 * Names must stay syntactically valid for their symbol kind. Query Puppy rejects
 * anything it cannot insert safely instead of producing broken T-SQL.
 */
export function validateDocumentSemanticRenameName(
  kind: DocumentSemanticSymbolKind,
  name: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (name.length === 0) return { ok: false, reason: "the new name is empty" };
  if (name !== name.trim())
    return { ok: false, reason: "the new name has leading or trailing space" };
  if (/[\r\n]/.test(name))
    return { ok: false, reason: "the new name spans multiple lines" };
  if (kind === "localVariable" || kind === "tableVariable")
    return variableName.test(name)
      ? { ok: true }
      : {
          ok: false,
          reason:
            "a variable name must start with @ and contain only letters, digits, _, @, $, or #",
        };
  if (kind === "temporaryTable")
    return tempTableName.test(name)
      ? { ok: true }
      : {
          ok: false,
          reason:
            "a temporary-table name must start with # or ## and contain only letters, digits, _, @, $, or #",
        };
  return plainIdentifier.test(name)
    ? { ok: true }
    : {
        ok: false,
        reason:
          "a CTE or row-source alias must be a plain identifier containing only letters, digits, _, @, $, or #",
      };
}

const scopeOverlaps = (
  left: DocumentSemanticSymbol,
  right: DocumentSemanticSymbol,
): boolean =>
  left.scope.range.start < right.scope.range.end &&
  right.scope.range.start < left.scope.range.end;

const collides = (
  index: DocumentSemanticSymbolIndex,
  symbol: DocumentSemanticSymbol,
  name: string,
): boolean => {
  const target = normalized(name);
  return index.symbols.some((candidate) => {
    if (candidate.id === symbol.id) return false;
    if (candidate.normalizedName !== target) return false;
    const variableLike =
      symbol.kind === "localVariable" || symbol.kind === "tableVariable";
    if (variableLike)
      return (
        (candidate.kind === "localVariable" ||
          candidate.kind === "tableVariable") &&
        candidate.scope.id === symbol.scope.id
      );
    return (
      (candidate.kind === "cte" || candidate.kind === "rowSourceAlias") &&
      scopeOverlaps(candidate, symbol)
    );
  });
};

/**
 * Plans one document-local rename. Every occurrence shares the canonical symbol
 * identity, so shadowed and sibling scopes are never touched.
 */
export function planDocumentSemanticRename(
  sql: string,
  index: DocumentSemanticSymbolIndex,
  symbol: DocumentSemanticSymbol,
  newName: string,
): DocumentSemanticRenamePlan {
  const validation = validateDocumentSemanticRenameName(symbol.kind, newName);
  if (!validation.ok) return validation;
  if (normalized(newName) === symbol.normalizedName)
    return { ok: true, placeholder: symbol.name, edits: [] };
  if (collides(index, symbol, newName))
    return {
      ok: false,
      reason: `'${newName}' is already declared in this scope`,
    };

  const occurrences = semanticOccurrencesForSymbol(index, symbol.id, true);
  if (occurrences.length === 0)
    return { ok: false, reason: "the symbol has no resolvable occurrences" };

  const variableLike =
    symbol.kind === "localVariable" || symbol.kind === "tableVariable";
  const useDelimiters =
    !variableLike && isDelimitedDeclaration(sql, symbol.declaration);
  const text = useDelimiters ? delimited(newName) : newName;
  return {
    ok: true,
    placeholder: symbol.name,
    edits: occurrences.map((occurrence) => ({
      range: occurrence.range,
      text,
    })),
  };
}
