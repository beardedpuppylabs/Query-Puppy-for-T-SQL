import { DatabaseIndex } from "../metadata/DatabaseIndex.js";
import {
  normalizeName,
  type ColumnMetadata,
  type DatabaseObject,
} from "../metadata/MetadataModels.js";
import {
  isDeclaredForeignKeyRelationship,
  isProductionRelationship,
  productionRelationshipRank,
  RelationshipProvenance,
  type Relationship,
} from "../relationships/RelationshipModels.js";
import { resolveHeuristicRelationshipCandidate } from "../relationships/HeuristicRelationshipCandidatePolicy.js";
import { quoteIdentifier } from "../metadata/SqlTypeFormatter.js";
import type {
  SqlCompletionContext,
  SqlContextKind,
} from "../parser/SqlContextResolver.js";
import {
  analyzeDocumentSemantics,
  resolveVisibleRowSource,
  type DocumentSemanticModel,
  type RowSource,
  type SemanticCatalog,
  type ScopedRowSource,
} from "../parser/DocumentSemanticAnalyzer.js";
import { tokenizeSql } from "../parser/SqlTokenizer.js";
import { statementTokenRangeAtCursor } from "../parser/StatementBoundary.js";
import { resolveDocumentSymbols } from "../parser/DocumentSymbols.js";
import { containsMatch } from "./ContainsMatcher.js";
import type { CompletionCandidate } from "./CompletionCandidate.js";
import { sortCandidates, TYPE_ORDER } from "./CompletionSorter.js";
import { analyzeDmlCompletion } from "../parser/DmlCallAnalyzer.js";
import {
  classifyCompletionContext,
  completionDomainPolicy,
} from "../parser/CompletionContextClassifier.js";
import {
  inferExpectedTypeAtCursor,
  type ExpectedTypeContext,
} from "../parser/SqlTypeInference.js";
import {
  compareSqlTypes,
  describeSqlType,
} from "../metadata/SqlTypeDescriptor.js";
import {
  BUILTIN_FUNCTIONS,
  DATEPART_VALUES,
} from "../parser/BuiltinFunctionCatalog.js";
import { resolveCallableAtCursor } from "../parser/CallableAnalyzer.js";
import { ROW_SOURCE_OBJECT_KINDS } from "../parser/CatalogObjectResolver.js";

export interface CompletionScope extends SemanticCatalog {
  readonly databaseNames?: readonly string[];
}
const normalizedDatabase = (database: string): string =>
  database.toLocaleLowerCase("en-US");
export const objectCandidate = (
  object: DatabaseObject,
  database: string,
): CompletionCandidate => ({
  name: object.name,
  normalizedName: object.normalizedName,
  kind: object.kind,
  database,
  schema: object.schema,
  parameters: object.parameters,
  ...(object.returnType ? { returnType: object.returnType } : {}),
  sourceObject: object,
  ...(object.baseObjectName ? { baseObjectName: object.baseObjectName } : {}),
});
const schemaCandidate = (
  schema: string,
  database: string,
  priority = 0,
): CompletionCandidate => ({
  name: schema,
  normalizedName: normalizeName(schema),
  kind: "schema",
  database,
  insertText: `${quoteIdentifier(schema)}.`,
  triggerSuggest: true,
  priority,
});

export function createCandidates(
  context: SqlCompletionContext,
  scopeOrIndex?: CompletionScope | DatabaseIndex,
  semanticModel?: DocumentSemanticModel,
): CompletionCandidate[] {
  const scope = toScope(scopeOrIndex);
  const activeIndex = scope?.indexes.get(
    normalizedDatabase(scope.activeDatabase),
  );
  const semantics =
    semanticModel ??
    analyzeDocumentSemantics(context.sql, context.cursor, scope);
  const clauseContext = classifyCompletionContext(
    context.sql,
    context.cursor,
    semantics,
  );
  const policy = completionDomainPolicy(clauseContext);
  const callable = scope
    ? resolveCallableAtCursor(context.sql, context.cursor, scope)
    : undefined;
  const expected = scope
    ? inferExpectedTypeAtCursor(
        context.sql,
        context.cursor,
        scope,
        semantics,
        callable ?? false,
      )
    : undefined;
  if (context.rowSourcePhase) {
    if (
      context.rowSourcePhase.joinAllowsOn &&
      context.rowSourcePhase.kind !== "explicitAs"
    )
      return [
        {
          name: "ON",
          normalizedName: "on",
          kind: "keyword",
          insertText: "ON ",
          documentation: "T-SQL JOIN condition",
        },
      ];
    return [];
  }
  if (scope) {
    const dml = analyzeDmlCompletion(
      context.sql,
      context.cursor,
      scope,
      semantics.aliases,
    );
    if (dml?.kind === "none") return [];
    if (dml?.kind === "columns" || dml?.kind === "pseudo") {
      const dmlCandidates = scopedColumnCandidates(dml.source, scope).filter(
        (column) => containsMatch(column.normalizedName, context.search),
      );
      return sortCandidates(
        applyTypeCompatibility(dmlCandidates, expected?.expectedType),
        context.search,
        "member",
      );
    }
    if (dml?.kind === "parameters")
      return dml.parameters
        .filter((parameter) =>
          containsMatch(normalizeName(parameter.name), context.search),
        )
        .map((parameter) => ({
          name: parameter.name,
          normalizedName: normalizeName(parameter.name),
          kind: "procedureParameter" as const,
          sqlType: parameter.type,
          nullable: false,
          parameterOutput: parameter.output,
        }));
    if (context.kind === "expression" && clauseContext.clause === "window") {
      const candidates = ["ORDER BY", "PARTITION BY"]
        .map((name) => ({
          name,
          normalizedName: normalizeName(name),
          kind: "keyword" as const,
          insertText: `${name} `,
          documentation: "T-SQL window clause",
        }))
        .filter((candidate) =>
          containsMatch(candidate.normalizedName, context.search),
        );
      return sortCandidates(candidates, context.search, "expression");
    }
    const parameter = callable?.signature.parameters[callable.activeParameter];
    if (context.kind === "expression" && parameter?.semantic === "datepart") {
      const candidates = DATEPART_VALUES.map((value) => ({
        name: value.name,
        normalizedName: normalizeName(value.name),
        kind: "keyword" as const,
        searchText: normalizeName([value.name, ...value.aliases].join(" ")),
        documentation: `T-SQL datepart (${value.aliases.join(", ")})`,
      })).filter((candidate) =>
        containsMatch(candidate.searchText, context.search),
      );
      return sortCandidates(candidates, context.search, "expression");
    }
  }
  let candidates: CompletionCandidate[] = [];
  let memberSource: RowSource | undefined;
  let sortKind = context.kind;
  if (context.kind === "unsupported") return [];
  if (context.kind === "member") {
    if (clauseContext.finalSetOrderBy) return [];
    const alias = context.qualifier?.parts[0] ?? "";
    const binding = clauseContext.join
      ? clauseContext.join.visibleAtCursor.find(
          (item) => normalizeName(item.qualifier) === normalizeName(alias),
        )
      : resolveVisibleRowSource(semantics, alias);
    if (binding) {
      memberSource = rebindIdentityLessSource(
        binding.source,
        alias,
        context.sql,
        context.cursor,
        scope,
      );
      candidates = scopedColumnCandidates(memberSource, scope);
    }
  } else if (context.kind === "qualified") {
    const parts = context.qualifier?.parts ?? [];
    if (parts.length === 2 && clauseContext.finalSetOrderBy) return [];
    const binding = clauseContext.join
      ? clauseContext.join.visibleAtCursor.find(
          (item) =>
            normalizeName(item.qualifier) === normalizeName(parts[0] ?? ""),
        )
      : resolveVisibleRowSource(semantics, parts[0] ?? "");
    if (parts.length === 2 && binding) {
      memberSource = rebindIdentityLessSource(
        binding.source,
        parts[0] ?? "",
        context.sql,
        context.cursor,
        scope,
      );
      candidates = scopedColumnCandidates(memberSource, scope);
      sortKind = "member";
    } else if (parts.length === 2 && scope) {
      const qualifier = parts[0] ?? "";
      if (activeIndex?.hasSchema(qualifier)) {
        candidates = objectsInSchema(activeIndex, qualifier, context.baseKind);
        sortKind = context.baseKind;
      } else {
        const databaseIndex = scope.indexes.get(normalizedDatabase(qualifier));
        if (databaseIndex) {
          // `Database.` is a schema position, so schemas stay primary here.
          candidates = databaseIndex.metadata.schemas.map((schema) =>
            schemaCandidate(schema, databaseIndex.metadata.database),
          );
          if (context.search)
            candidates.push(
              ...objectsAcrossSchemas(databaseIndex, context.baseKind).map(
                (candidate) => ({
                  ...candidate,
                  priority: 1,
                }),
              ),
            );
          sortKind = context.search ? context.baseKind : "schema";
        }
      }
    } else if (parts.length === 3 && scope) {
      const database = parts[0] ?? "";
      const schema = parts[1] || "dbo";
      const databaseIndex = scope.indexes.get(normalizedDatabase(database));
      if (databaseIndex)
        candidates = objectsInSchema(databaseIndex, schema, context.baseKind);
      sortKind = context.baseKind;
    }
  } else {
    const allowed = new Set(TYPE_ORDER[context.kind]);
    if (activeIndex) {
      // Schemas and databases stay available but must never outrank real
      // relations, so they carry a later priority in row-source contexts.
      if (context.kind === "rowSource" || context.kind === "dmlTarget")
        candidates.push(
          ...activeIndex.metadata.schemas.map((schema) =>
            schemaCandidate(schema, activeIndex.metadata.database, 2),
          ),
        );
      candidates.push(
        ...unqualifiedObjectCandidates(activeIndex, allowed).map(
          (candidate) => ({
            ...candidate,
            ...(context.kind === "rowSource" || context.kind === "dmlTarget"
              ? { priority: 1 }
              : {}),
            ...(context.kind === "expression" ? { priority: 100 } : {}),
          }),
        ),
      );
    }
    candidates.push(
      ...semantics.rowSources
        .filter(
          (local) =>
            allowed.has(local.sourceKind) &&
            !["derivedTable", "values"].includes(local.sourceKind),
        )
        .map((local) => ({
          name: local.name,
          normalizedName: normalizeName(local.name),
          kind: local.sourceKind,
          ...(context.kind === "rowSource" || context.kind === "dmlTarget"
            ? { priority: 1 }
            : {}),
        })),
    );
    if (context.kind === "expression") {
      const fallbackVisible = semantics.activeQueryScope
        ? semantics.visibleRowSources
        : [...context.symbols.aliases.keys()].flatMap((qualifier) => {
            const source = semantics.aliases.get(qualifier);
            return source
              ? [
                  {
                    source: rebindIdentityLessSource(
                      source,
                      qualifier,
                      context.sql,
                      context.cursor,
                      scope,
                    ),
                    qualifier,
                    explicitAlias: true,
                    scopeDistance: 0,
                    outer: false,
                  },
                ]
              : [];
          });
      const visible = clauseContext.join
        ? [
            ...clauseContext.join.leftVisibleRowSources,
            ...(clauseContext.join.currentRightRowSource
              ? [clauseContext.join.currentRightRowSource]
              : []),
            ...clauseContext.join.outerRowSources,
          ]
        : fallbackVisible;
      for (const binding of clauseContext.finalSetOrderBy ? [] : visible)
        candidates.push(
          ...scopedColumnCandidates(binding.source, scope).map((candidate) => ({
            ...candidate,
            sourceQualifier: binding.qualifier,
            ...(binding.explicitAlias
              ? {
                  insertText: `${quoteIdentifier(binding.qualifier)}.${quoteIdentifier(candidate.name)}`,
                }
              : {}),
            outerScope: binding.outer,
            priority: clauseContext.allowProjectionAliases
              ? binding.scopeDistance + 2
              : binding.scopeDistance,
          })),
        );
      if (policy.allowProjectionAliases) {
        // A projection alias is an additional candidate. A plain projected column is
        // already offered by its canonical physical candidate, which carries the
        // complete column metadata; adding the bare projection copy as well would
        // list the same column twice in the native widget.
        const physical = new Set(
          candidates.flatMap((candidate) =>
            candidate.kind === "column" ? [candidate.normalizedName] : [],
          ),
        );
        candidates.push(
          ...semantics.orderByColumns
            .filter((column) => !physical.has(column.normalizedName))
            .map((column) => ({
              name: column.name,
              normalizedName: column.normalizedName,
              kind: "column" as const,
              sqlType: column.type,
              nullable: column.nullable,
              column,
              priority: 0,
            })),
        );
      }
      if (policy.allowRowSourceAliases)
        candidates.push(
          ...visible.map((binding) => ({
            name: binding.qualifier,
            normalizedName: normalizeName(binding.qualifier),
            kind: "rowSourceAlias" as const,
            sourceQualifier: binding.qualifier,
            outerScope: binding.outer,
            priority: binding.scopeDistance + 50,
          })),
        );
      candidates.push(
        ...semantics.localVariables
          .filter((variable) => variable.kind === "scalar")
          .map((variable) => ({
            name: variable.name,
            normalizedName: variable.normalizedName,
            kind: "variable" as const,
            ...(variable.type ? { sqlType: variable.type } : {}),
            nullable: true,
          })),
      );
    }
    if (
      (context.kind === "rowSource" || context.kind === "dmlTarget") &&
      scope?.databaseNames
    )
      candidates.push(
        ...scope.databaseNames.map((database) => ({
          name: database,
          normalizedName: normalizeName(database),
          kind: "database" as const,
          database,
          priority: 3,
        })),
      );
    if (context.kind === "expression")
      candidates.push(
        ...BUILTIN_FUNCTIONS.map((builtin) => ({
          name: builtin.name,
          normalizedName: builtin.normalizedName,
          kind: "builtinFunction" as const,
          parameters: builtin.parameters.map((parameter) => ({
            ...parameter,
            output: false,
          })),
          returnRule: builtin.returnRule,
          documentation: builtin.description,
          ...(builtin.returnRule.kind === "fixed"
            ? { returnType: builtin.returnRule.type }
            : {}),
          priority: 100,
        })),
        ...["NULL", "CASE", "CAST", "CONVERT"].map((name) => ({
          name,
          normalizedName: normalizeName(name),
          kind: "keyword" as const,
          priority: 100,
        })),
      );
  }
  if (clauseContext.join && scope) {
    const predicate = analyzeJoinPredicatePosition(
      context.sql,
      clauseContext.join.conditionRange,
    );
    if (predicate.ready)
      candidates.push(
        ...joinPredicateCandidates(
          clauseContext.join.currentRightRowSource,
          clauseContext.join.leftVisibleRowSources,
          scope,
          predicate,
        ),
      );
  }
  if (
    context.baseKind === "rowSource" &&
    scope &&
    isJoinSourcePosition(context.sql, context.cursor)
  )
    candidates = rankRelatedRowSources(
      candidates,
      semantics.visibleRowSources.filter(
        (binding) =>
          binding.scopeDistance === 0 &&
          binding.source.origin.start < context.replacementStart,
      ),
      scope,
    );
  const aliasable = new Set([
    "table",
    "view",
    "tableValuedFunction",
    "synonym",
    "cte",
    "tempTable",
    "tableVariable",
  ]);
  if (context.baseKind === "rowSource")
    candidates = candidates.map((candidate) =>
      aliasable.has(candidate.kind) && !candidate.triggerSuggest
        ? { ...candidate, triggerAliasSuggest: true }
        : candidate,
    );
  const unique = new Map<string, CompletionCandidate>();
  for (const candidate of candidates)
    unique.set(
      `${candidate.kind}:${candidate.database ?? ""}:${candidate.schema ?? ""}:${candidate.normalizedName}:${candidate.sourceQualifier ?? ""}`,
      candidate,
    );
  const filtered = [...unique.values()].filter((candidate) =>
    containsMatch(
      candidate.searchText ?? candidate.normalizedName,
      context.search,
    ),
  );
  return sortCandidates(
    applyTypeCompatibility(
      rankComparisonRelationshipCandidates(
        filtered,
        expected,
        memberSource,
        scope,
      ),
      expected?.expectedType,
    ),
    context.search,
    sortKind,
  );
}

function physicalSource(
  source: RowSource,
  scope: SemanticCatalog,
):
  | { readonly object: DatabaseObject; readonly index: DatabaseIndex }
  | undefined {
  const database = source.database ?? scope.activeDatabase;
  const index = scope.indexes.get(normalizedDatabase(database));
  const object =
    source.sourceObject ??
    (source.schema ? index?.findObject(source.schema, source.name) : undefined);
  return index && object?.kind === "table" ? { object, index } : undefined;
}

function rankComparisonRelationshipCandidates(
  candidates: readonly CompletionCandidate[],
  expected: ExpectedTypeContext | undefined,
  memberSource: RowSource | undefined,
  scope: CompletionScope | undefined,
): CompletionCandidate[] {
  if (
    !scope ||
    !memberSource ||
    expected?.source !== "comparisonOperand" ||
    !expected.comparisonColumn
  )
    return [...candidates];
  const comparison = physicalSource(expected.comparisonColumn.source, scope);
  const member = physicalSource(memberSource, scope);
  if (!comparison || !member || comparison.index !== member.index)
    return [...candidates];
  const relatedColumns = new Map<string, number>();
  for (const relationship of comparison.index
    .relationshipsBetween(comparison.object, member.object)
    .filter(isProductionRelationship)) {
    for (const mapping of relationship.mappings) {
      if (
        comparison.object.id === relationship.source.objectId &&
        member.object.id === relationship.target.objectId &&
        normalizeName(mapping.sourceColumnName) ===
          expected.comparisonColumn.column.normalizedName
      )
        addRelationshipColumn(
          relatedColumns,
          mapping.targetColumnName,
          relationship,
        );
      if (
        comparison.object.id === relationship.target.objectId &&
        member.object.id === relationship.source.objectId &&
        normalizeName(mapping.targetColumnName) ===
          expected.comparisonColumn.column.normalizedName
      )
        addRelationshipColumn(
          relatedColumns,
          mapping.sourceColumnName,
          relationship,
        );
    }
  }
  if (!relatedColumns.size) return [...candidates];
  return candidates.map((candidate) =>
    relatedColumns.has(candidate.normalizedName)
      ? {
          ...candidate,
          priority:
            (candidate.priority ?? 0) -
            relationshipComparisonBoost(
              relatedColumns.get(candidate.normalizedName),
            ),
        }
      : candidate,
  );
}

function relationshipComparisonBoost(rank: number | undefined): number {
  if (rank === undefined || rank < 0 || rank > 3) return 0;
  return 4 - rank;
}

function addRelationshipColumn(
  columns: Map<string, number>,
  columnName: string,
  relationship: Relationship,
): void {
  const name = normalizeName(columnName);
  const rank = productionRelationshipRank(relationship) ?? 1;
  columns.set(name, Math.min(columns.get(name) ?? rank, rank));
}

interface JoinPredicatePosition {
  readonly ready: boolean;
  readonly replacementStart: number;
  readonly usedComparisons: ReadonlySet<string>;
}

function analyzeJoinPredicatePosition(
  sql: string,
  range: { readonly start: number; readonly end: number },
): JoinPredicatePosition {
  const tokens = tokenizeSql(sql).filter(
    (token) => token.start >= range.start && token.start < range.end,
  );
  let depth = 0;
  let between = false;
  let currentStart = range.start;
  for (const token of tokens) {
    if (token.text === "(") {
      depth++;
      continue;
    }
    if (token.text === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;
    if (token.normalized === "between") {
      between = true;
      continue;
    }
    if (token.normalized === "and" && between) {
      between = false;
      continue;
    }
    if (token.normalized === "and" || token.normalized === "or") {
      currentStart = token.end;
      between = false;
    }
  }
  const completed = tokens.filter((token) => token.end <= currentStart);
  const current = tokens.filter((token) => token.start >= currentStart);
  const reference =
    current.length === 0 ||
    (current.length === 1 && current[0]?.kind === "identifier") ||
    (current.length === 2 &&
      current[0]?.kind === "identifier" &&
      current[1]?.text === ".") ||
    (current.length === 3 &&
      current[0]?.kind === "identifier" &&
      current[1]?.text === "." &&
      current[2]?.kind === "identifier");
  return {
    ready: reference,
    replacementStart: current[0]?.start ?? range.end,
    usedComparisons: completedJoinComparisons(completed),
  };
}

function completedJoinComparisons(
  tokens: readonly ReturnType<typeof tokenizeSql>[number][],
): ReadonlySet<string> {
  const comparisons = new Set<string>();
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index]?.text !== "=") continue;
    const left = columnReferenceBefore(tokens, index);
    const right = columnReferenceAfter(tokens, index);
    if (left && right) comparisons.add(comparisonIdentity(left, right));
  }
  return comparisons;
}

function columnReferenceBefore(
  tokens: readonly ReturnType<typeof tokenizeSql>[number][],
  equals: number,
): string | undefined {
  const qualifier = tokens[equals - 3];
  const dot = tokens[equals - 2];
  const column = tokens[equals - 1];
  return qualifier?.kind === "identifier" &&
    dot?.text === "." &&
    column?.kind === "identifier"
    ? `${normalizeName(qualifier.text)}.${normalizeName(column.text)}`
    : undefined;
}

function columnReferenceAfter(
  tokens: readonly ReturnType<typeof tokenizeSql>[number][],
  equals: number,
): string | undefined {
  const qualifier = tokens[equals + 1];
  const dot = tokens[equals + 2];
  const column = tokens[equals + 3];
  return qualifier?.kind === "identifier" &&
    dot?.text === "." &&
    column?.kind === "identifier"
    ? `${normalizeName(qualifier.text)}.${normalizeName(column.text)}`
    : undefined;
}

function comparisonIdentity(left: string, right: string): string {
  return left < right ? `${left}=${right}` : `${right}=${left}`;
}

function applyTypeCompatibility(
  candidates: readonly CompletionCandidate[],
  expected?: ReturnType<typeof describeSqlType>,
): CompletionCandidate[] {
  if (!expected || expected.kind === "unknown") return [...candidates];
  return candidates.map((candidate) => {
    const actual = candidate.sqlType ?? candidate.returnType;
    return {
      ...candidate,
      expectedType: expected,
      typeCompatibility: actual
        ? compareSqlTypes(expected, describeSqlType(actual))
        : "unknown",
    };
  });
}

function rebindIdentityLessSource(
  source: RowSource,
  alias: string,
  sql: string,
  cursor: number,
  scope?: CompletionScope,
): RowSource {
  if (!scope || source.sourceObject || source.schema || source.database)
    return source;
  // A document-local source already owns its columns. Rebinding a CTE, temp table,
  // or table variable to a same-named physical object would replace its real
  // projections with unrelated catalog columns.
  if (
    source.sourceKind === "cte" ||
    source.sourceKind === "tempTable" ||
    source.sourceKind === "tableVariable"
  )
    return source;
  const tokens = tokenizeSql(sql);
  const statement = statementTokenRangeAtCursor(tokens, cursor);
  const reference = resolveDocumentSymbols(
    tokens.slice(statement.start, statement.end),
    Number.POSITIVE_INFINITY,
  ).aliases.get(normalizeName(alias));
  if (!reference) return source;
  const database = reference.database ?? scope.activeDatabase;
  const index = scope.indexes.get(normalizedDatabase(database));
  const object = reference.schema
    ? index?.findObject(reference.schema, reference.name)
    : index?.findUniqueObject(reference.name, ROW_SOURCE_OBJECT_KINDS);
  if (!object) return source;
  return {
    ...source,
    name: object.name,
    database,
    schema: object.schema,
    sourceObject: object,
    columns: object.columns,
  };
}

function physicalBinding(
  binding: ScopedRowSource,
  scope: CompletionScope,
):
  | { readonly object: DatabaseObject; readonly index: DatabaseIndex }
  | undefined {
  return physicalSource(binding.source, scope);
}

function renderJoinPredicate(
  relationship: Relationship,
  right: ScopedRowSource,
  left: ScopedRowSource,
  rightObject: DatabaseObject,
  mappings = relationship.mappings,
): string {
  const rightIsSource = rightObject.id === relationship.source.objectId;
  return mappings
    .map((mapping) => {
      const rightColumn = rightIsSource
        ? mapping.sourceColumnName
        : mapping.targetColumnName;
      const leftColumn = rightIsSource
        ? mapping.targetColumnName
        : mapping.sourceColumnName;
      return `${quoteIdentifier(right.qualifier)}.${quoteIdentifier(rightColumn)} = ${quoteIdentifier(left.qualifier)}.${quoteIdentifier(leftColumn)}`;
    })
    .join(" AND ");
}

function joinPredicateCandidates(
  right: ScopedRowSource | undefined,
  leftSources: readonly ScopedRowSource[],
  scope: CompletionScope,
  position: JoinPredicatePosition,
): CompletionCandidate[] {
  if (!right) return [];
  const resolvedRight = physicalBinding(right, scope);
  if (!resolvedRight) return [];
  const rightDatabase = normalizeName(
    right.source.database ?? scope.activeDatabase,
  );
  return leftSources.flatMap((left) => {
    if (
      normalizeName(left.source.database ?? scope.activeDatabase) !==
      rightDatabase
    )
      return [];
    const resolvedLeft = physicalBinding(left, scope);
    if (!resolvedLeft || resolvedLeft.index !== resolvedRight.index) return [];
    const relationships = resolvedRight.index
      .relationshipsBetween(resolvedRight.object, resolvedLeft.object)
      .filter(isProductionRelationship);
    const heuristic = resolveHeuristicRelationshipCandidate(
      resolvedRight.index,
      resolvedRight.object,
      resolvedLeft.object,
    );
    return [...relationships, ...(heuristic ? [heuristic] : [])].flatMap(
      (relationship) => {
        const rightIsSource =
          resolvedRight.object.id === relationship.source.objectId;
        const missing = relationship.mappings.filter((mapping) => {
          const rightColumn = rightIsSource
            ? mapping.sourceColumnName
            : mapping.targetColumnName;
          const leftColumn = rightIsSource
            ? mapping.targetColumnName
            : mapping.sourceColumnName;
          const rightReference = `${normalizeName(right.qualifier)}.${normalizeName(rightColumn)}`;
          const leftReference = `${normalizeName(left.qualifier)}.${normalizeName(leftColumn)}`;
          return !position.usedComparisons.has(
            comparisonIdentity(rightReference, leftReference),
          );
        });
        if (missing.length === 0) return [];
        const predicate = renderJoinPredicate(
          relationship,
          right,
          left,
          resolvedRight.object,
          missing,
        );
        return [
          {
            name: predicate,
            normalizedName: normalizeName(predicate),
            searchText: normalizeName(
              `${predicate} ${relationshipSearchDescription(relationship)} ${relationship.mappings.flatMap((mapping) => [mapping.sourceColumnName, mapping.targetColumnName]).join(" ")}`,
            ),
            kind: "joinPredicate" as const,
            database: relationship.source.database,
            insertText: predicate,
            replacementStart: position.replacementStart,
            relationship,
            priority: -100 + (productionRelationshipRank(relationship) ?? 10),
          },
        ];
      },
    );
  });
}

function relationshipSearchDescription(relationship: Relationship): string {
  if (isDeclaredForeignKeyRelationship(relationship))
    return relationship.declaredForeignKey.constraintName;
  if (relationship.provenance === RelationshipProvenance.UserConfirmed)
    return "user confirmed relationship";
  if (relationship.provenance === RelationshipProvenance.ProjectDefined)
    return "project relationship";
  if (relationship.provenance === RelationshipProvenance.LearnedFromQuery)
    return "learned relationship repeated join usage strong evidence";
  return "heuristic suggested relationship candidate";
}

function isJoinSourcePosition(sql: string, cursor: number): boolean {
  const tokens = tokenizeSql(sql).filter((token) => token.start < cursor);
  for (let index = tokens.length - 1; index >= 0; index--) {
    const word = tokens[index]?.normalized;
    if (word === "join") return true;
    if (
      ["from", "on", "where", "group", "having", "order"].includes(word ?? "")
    )
      return false;
  }
  return false;
}

function rankRelatedRowSources(
  candidates: readonly CompletionCandidate[],
  leftSources: readonly ScopedRowSource[],
  scope: CompletionScope,
): CompletionCandidate[] {
  const left = leftSources.flatMap((binding) => {
    const resolved = physicalBinding(binding, scope);
    return resolved ? [{ binding, ...resolved }] : [];
  });
  return candidates.map((candidate) => {
    const object = candidate.sourceObject;
    if (!object || object.kind !== "table" || object.id === undefined)
      return candidate;
    const database = normalizeName(candidate.database ?? scope.activeDatabase);
    const index = scope.indexes.get(database);
    if (!index) return candidate;
    const relationships = left.flatMap((source) =>
      source.index === index
        ? index
            .relationshipsBetween(source.object, object)
            .filter(isProductionRelationship)
        : [],
    );
    const bestRank = relationships.reduce(
      (best, relationship) =>
        Math.min(best, productionRelationshipRank(relationship) ?? 10),
      10,
    );
    return relationships.length
      ? {
          ...candidate,
          priority: -20 + bestRank,
          relatedRelationshipCount: relationships.length,
          relationships,
        }
      : candidate;
  });
}

/**
 * Canonical column candidate builder shared by completion and semantic Hover.
 *
 * Context may change ranking and grouping, but never the column identity or its
 * canonical metadata.
 */
export function columnCandidate(
  column: ColumnMetadata,
  object: DatabaseObject | undefined,
  index: DatabaseIndex | undefined,
  database?: string,
  schema?: string,
): CompletionCandidate {
  return {
    name: column.name,
    normalizedName: column.normalizedName,
    kind: "column",
    sqlType: column.type,
    nullable: column.nullable,
    column,
    ...(object?.kind === "table" ? { physicalColumn: true } : {}),
    ...(database ? { database } : {}),
    ...(schema ? { schema } : {}),
    ...(object ? { sourceObject: object } : {}),
    ...relationshipProperties(index, object, column.name),
  };
}

function localColumnCandidates(
  source: RowSource,
  index?: DatabaseIndex,
  physicalObject?: DatabaseObject,
): CompletionCandidate[] {
  const object = physicalObject ?? source.sourceObject;
  return source.columns.map((column) =>
    columnCandidate(column, object, index, source.database, source.schema),
  );
}

function scopedColumnCandidates(
  source: RowSource,
  scope?: CompletionScope,
): CompletionCandidate[] {
  const database = source.database ?? scope?.activeDatabase ?? "";
  const index = scope?.indexes.get(normalizedDatabase(database));
  const indexedObject = source.schema
    ? index?.findObject(source.schema, source.name)
    : undefined;
  const physicalObject = indexedObject ?? source.sourceObject;
  if (source.columns.length || !scope)
    return localColumnCandidates(source, index, physicalObject);
  const object = physicalObject;
  if (!object) return [];
  return object.columns.map((column) =>
    columnCandidate(
      column,
      object,
      index,
      index?.metadata.database ?? database,
      object.schema,
    ),
  );
}

function relationshipProperties(
  index: DatabaseIndex | undefined,
  object: DatabaseObject | undefined,
  columnName: string,
): Pick<CompletionCandidate, "keyRoles" | "keys" | "relationships"> {
  if (!index || !object || object.kind !== "table") return {};
  const keys = index.keysForColumn(object, columnName);
  const relationships = index
    .relationshipsForColumn(object, columnName)
    .filter(isDeclaredForeignKeyRelationship);
  const outgoingRelationships = index
    .outgoingRelationshipsForColumn(object, columnName)
    .filter(isDeclaredForeignKeyRelationship);
  const roles: ("PK" | "UQ" | "FK")[] = [];
  if (keys.some((key) => key.kind === "primaryKey")) roles.push("PK");
  if (keys.some((key) => key.kind !== "primaryKey")) roles.push("UQ");
  if (outgoingRelationships.length) roles.push("FK");
  return {
    ...(roles.length ? { keyRoles: roles } : {}),
    ...(keys.length ? { keys } : {}),
    ...(relationships.length ? { relationships } : {}),
  };
}

/** Schema whose qualification may be omitted in unqualified completion. */
const DEFAULT_SCHEMA = "dbo";

const schemaQualifiedName = (object: DatabaseObject): string =>
  `${object.schema}.${object.name}`;

const schemaQualifiedInsertText = (object: DatabaseObject): string =>
  `${quoteIdentifier(object.schema)}.${quoteIdentifier(object.name)}`;

/**
 * Displays and inserts an object with its schema.
 *
 * The bare object name stays the semantic identity and Contains source, so
 * `searchText` keeps the qualified label matchable by the object name and by the
 * schema fragment the user may type.
 */
const qualifiedObjectCandidate = (
  object: DatabaseObject,
  database: string,
): CompletionCandidate => ({
  ...objectCandidate(object, database),
  name: schemaQualifiedName(object),
  searchText: normalizeName(`${object.name} ${schemaQualifiedName(object)}`),
  insertText: schemaQualifiedInsertText(object),
});

function objectsAcrossSchemas(
  index: DatabaseIndex,
  context: SqlContextKind,
): CompletionCandidate[] {
  const allowed = new Set(TYPE_ORDER[context]);
  return index.objects
    .filter((object) => allowed.has(object.kind))
    .map((object) => ({
      ...objectCandidate(object, index.metadata.database),
      name: schemaQualifiedName(object),
      insertText: schemaQualifiedInsertText(object),
    }));
}

function unqualifiedObjectCandidates(
  index: DatabaseIndex,
  allowed: ReadonlySet<string>,
): CompletionCandidate[] {
  const objects = index.objects.filter((object) => allowed.has(object.kind));
  const counts = new Map<string, number>();
  for (const object of objects)
    counts.set(
      object.normalizedName,
      (counts.get(object.normalizedName) ?? 0) + 1,
    );
  return objects.map((object) => {
    // SQL Server resolves a bare name through the user's default schema, so only
    // `dbo` may stay unqualified. Custom schemas must be inserted, and duplicate
    // names stay fully qualified for deterministic disambiguation.
    const needsSchema =
      normalizeName(object.schema) !== DEFAULT_SCHEMA ||
      (counts.get(object.normalizedName) ?? 0) > 1;
    return needsSchema
      ? qualifiedObjectCandidate(object, index.metadata.database)
      : objectCandidate(object, index.metadata.database);
  });
}

function objectsInSchema(
  index: DatabaseIndex,
  schema: string,
  context: SqlContextKind,
): CompletionCandidate[] {
  const allowed = new Set(TYPE_ORDER[context]);
  return index.objects
    .filter(
      (object) =>
        object.schema.toLowerCase() === schema.toLowerCase() &&
        allowed.has(object.kind),
    )
    .map((object) => objectCandidate(object, index.metadata.database));
}

function toScope(
  scopeOrIndex?: CompletionScope | DatabaseIndex,
): CompletionScope | undefined {
  if (!scopeOrIndex) return undefined;
  if (scopeOrIndex instanceof DatabaseIndex) {
    const database = scopeOrIndex.metadata.database;
    return {
      activeDatabase: database,
      indexes: new Map([[normalizedDatabase(database), scopeOrIndex]]),
    };
  }
  return scopeOrIndex;
}
