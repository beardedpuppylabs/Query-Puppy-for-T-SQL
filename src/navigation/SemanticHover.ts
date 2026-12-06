import type { DatabaseIndex } from "../metadata/DatabaseIndex.js";
import type { DatabaseObject } from "../metadata/MetadataModels.js";
import { normalizeName } from "../metadata/MetadataModels.js";
import {
  resolveVisibleRowSource,
  type DocumentSemanticModel,
  type SemanticCatalog,
} from "../parser/DocumentSemanticAnalyzer.js";
import { tokenizeSql, type SqlToken } from "../parser/SqlTokenizer.js";
import { statementTokenRangeAtCursor } from "../parser/StatementBoundary.js";
import {
  columnCandidate,
  objectCandidate,
} from "../completion/CandidateFactory.js";
import type { CompletionCandidate } from "../completion/CompletionCandidate.js";

export interface SemanticHoverTarget {
  /** The exact source range the Hover applies to. */
  readonly range: { readonly start: number; readonly end: number };
  readonly candidate: CompletionCandidate;
}

const isReferenceToken = (token: SqlToken | undefined): boolean =>
  token?.kind === "identifier" ||
  token?.kind === "temp" ||
  token?.kind === "variable" ||
  token?.text === ".";

const containsOffset = (
  range: { readonly start: number; readonly end: number },
  offset: number,
): boolean => range.start <= offset && offset <= range.end;

/** Resolves the dotted identifier chain that owns the cursor. */
function referenceChainAtOffset(
  sql: string,
  offset: number,
): { readonly parts: readonly SqlToken[]; readonly start: number } | undefined {
  const tokens = tokenizeSql(sql);
  const statement = statementTokenRangeAtCursor(tokens, offset);
  const scoped = tokens.slice(statement.start, statement.end);
  const index = scoped.findIndex((token) => containsOffset(token, offset));
  if (index < 0) return undefined;
  const token = scoped[index];
  if (token?.kind !== "identifier" && token?.kind !== "temp") return undefined;
  let start = index;
  while (start >= 2) {
    const separator = scoped[start - 1];
    const previous = scoped[start - 2];
    if (separator?.text !== "." || !isReferenceToken(previous)) break;
    start -= 2;
  }
  const parts: SqlToken[] = [];
  for (let i = start; i <= index; i++) {
    const current = scoped[i];
    if (!current || current.text === ".") continue;
    if (current.kind !== "identifier" && current.kind !== "temp")
      return undefined;
    parts.push(current);
  }
  const first = parts[0];
  if (!first) return undefined;
  return { parts, start: first.start };
}

function columnHover(
  model: DocumentSemanticModel,
  catalog: SemanticCatalog,
  qualifier: string,
  columnName: string,
  range: { readonly start: number; readonly end: number },
): SemanticHoverTarget | undefined {
  const binding = resolveVisibleRowSource(model, qualifier);
  if (!binding) return undefined;
  const database = binding.source.database ?? catalog.activeDatabase;
  const index = catalog.indexes.get(normalizeName(database));
  const object = binding.source.sourceObject;
  if (!index || !object) return undefined;
  const column = object.columns.find(
    (candidate) => candidate.normalizedName === normalizeName(columnName),
  );
  if (!column) return undefined;
  return {
    range,
    candidate: columnCandidate(column, object, index, database, object.schema),
  };
}

/**
 * Resolves an unqualified column only when exactly one visible RowSource owns it.
 * Ambiguity fails closed rather than guessing.
 */
function unqualifiedColumnHover(
  model: DocumentSemanticModel,
  catalog: SemanticCatalog,
  columnName: string,
  range: { readonly start: number; readonly end: number },
): SemanticHoverTarget | undefined {
  const normalized = normalizeName(columnName);
  const matches = model.visibleRowSources.flatMap((binding) => {
    const object = binding.source.sourceObject;
    if (!object) return [];
    const column = object.columns.find(
      (candidate) => candidate.normalizedName === normalized,
    );
    return column ? [{ binding, object, column }] : [];
  });
  const match = matches.length === 1 ? matches[0] : undefined;
  if (!match) return undefined;
  const database = match.binding.source.database ?? catalog.activeDatabase;
  const index = catalog.indexes.get(normalizeName(database));
  if (!index) return undefined;
  return {
    range,
    candidate: columnCandidate(
      match.column,
      match.object,
      index,
      database,
      match.object.schema,
    ),
  };
}

/** Resolves a physical RowSource binding whose canonical source name owns the cursor. */
function rowSourceObjectAtOffset(
  model: DocumentSemanticModel,
  catalog: SemanticCatalog,
  offset: number,
):
  | { readonly object: DatabaseObject; readonly index: DatabaseIndex }
  | undefined {
  for (const binding of model.visibleRowSources) {
    const name = binding.sourceName;
    if (!name || !containsOffset(name, offset)) continue;
    const object = binding.source.sourceObject;
    if (!object) continue;
    const database = binding.source.database ?? catalog.activeDatabase;
    const index = catalog.indexes.get(normalizeName(database));
    if (index) return { object, index };
  }
  return undefined;
}

/**
 * Resolves catalog-backed Hover content for a physical table/view column or a
 * physical object reference. Document-local symbols remain the responsibility of
 * the existing local-variable Hover path.
 */
export function resolveSemanticHoverTarget(
  sql: string,
  offset: number,
  model: DocumentSemanticModel,
  catalog: SemanticCatalog | undefined,
): SemanticHoverTarget | undefined {
  if (!catalog) return undefined;
  const chain = referenceChainAtOffset(sql, offset);
  if (!chain) return undefined;
  const last = chain.parts.at(-1);
  if (!last) return undefined;
  const range = { start: chain.start, end: last.end };
  const parts = chain.parts.map((token) => token.text);

  if (parts.length >= 2) {
    const target = columnHover(
      model,
      catalog,
      parts[0] ?? "",
      parts.at(-1) ?? "",
      range,
    );
    if (target) return target;
  }

  // A source-name token is the object itself, never a same-named column.
  const source = rowSourceObjectAtOffset(model, catalog, offset);
  if (source)
    return {
      range: { start: last.start, end: last.end },
      candidate: objectCandidate(source.object, source.index.metadata.database),
    };

  return unqualifiedColumnHover(model, catalog, parts[0] ?? "", range);
}
