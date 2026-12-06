import assert from "node:assert/strict";
import test from "node:test";
import { analyzeDocumentSemantics } from "../src/parser/DocumentSemanticAnalyzer.js";
import { DatabaseIndex } from "../src/metadata/DatabaseIndex.js";
import type {
  DatabaseMetadata,
  SqlType,
} from "../src/metadata/MetadataModels.js";
import { resolveSemanticHoverTarget } from "../src/navigation/SemanticHover.js";
import { candidateDocumentationMarkdown } from "../src/completion/CandidateDocumentation.js";
import { createCandidates } from "../src/completion/CandidateFactory.js";
import { resolveSqlContext } from "../src/parser/SqlContextResolver.js";

const column = (
  name: string,
  ordinal: number,
  nullable = false,
  type: SqlType = { name: "int" },
) => ({
  name,
  normalizedName: name.toLowerCase(),
  type,
  nullable,
  ordinal,
});

const metadata: DatabaseMetadata = {
  database: "IntelliSenseLab",
  schemas: ["billing"],
  loadedAt: 0,
  objects: [
    {
      id: 1,
      schema: "billing",
      name: "BillingAddresses",
      normalizedName: "billingaddresses",
      kind: "table",
      parameters: [],
      columns: [
        column("BillingAddressId", 1),
        column("BillingAddressText", 2, true, {
          name: "nvarchar",
          maxLength: 200,
        }),
      ],
    },
  ],
  keys: [
    {
      database: "IntelliSenseLab",
      objectId: 1,
      schema: "billing",
      objectName: "BillingAddresses",
      name: "PK_BillingAddresses",
      kind: "primaryKey",
      columns: [{ columnId: 1, columnName: "BillingAddressId", ordinal: 1 }],
      filtered: false,
    },
  ],
  foreignKeys: [],
};
const index = new DatabaseIndex(metadata);
const catalog = {
  activeDatabase: metadata.database,
  indexes: new Map([[metadata.database.toLowerCase(), index]]),
};

const sql = [
  "select *",
  "from BillingAddresses AS ba",
  "where ba.BillingAddressText <> ''",
].join("\n");

test("semantic hover resolves a physical column through its canonical RowSource binding", () => {
  const offset = sql.indexOf("BillingAddressText") + 3;
  const model = analyzeDocumentSemantics(sql, offset, catalog);
  const target = resolveSemanticHoverTarget(sql, offset, model, catalog);
  assert.ok(target, "physical column hover must resolve");
  assert.equal(target.candidate.name, "BillingAddressText");
  assert.equal(target.candidate.physicalColumn, true);
  assert.equal(target.candidate.nullable, true);
  assert.equal(target.candidate.sqlType?.name, "nvarchar");
  assert.equal(target.candidate.sourceObject?.name, "BillingAddresses");
  assert.equal(
    sql.slice(target.range.start, target.range.end),
    "ba.BillingAddressText",
  );
});

test("semantic hover reuses the canonical completion documentation", () => {
  const offset = sql.indexOf("BillingAddressText") + 3;
  const model = analyzeDocumentSemantics(sql, offset, catalog);
  const target = resolveSemanticHoverTarget(sql, offset, model, catalog);
  assert.ok(target);
  const hover = candidateDocumentationMarkdown(target.candidate);

  const context = resolveSqlContext(sql, sql.indexOf("BillingAddressText") + 3);
  const member = createCandidates(context, catalog, model).find(
    (candidate) => candidate.name === "BillingAddressText",
  );
  assert.ok(member, "the same column must be a completion candidate");
  assert.equal(candidateDocumentationMarkdown(member), hover);
  assert.match(hover, /\*\*Column\*\*/);
  assert.match(hover, /nvarchar\(100\)/);
  assert.match(hover, /NULL/);
});

test("semantic hover keeps the canonical PK role of a physical column", () => {
  const offset = sql.indexOf("BillingAddressText");
  const model = analyzeDocumentSemantics(sql, offset, catalog);
  const target = resolveSemanticHoverTarget(
    sql,
    sql.indexOf("ba.") + 3,
    model,
    catalog,
  );
  assert.equal(target, undefined, "alias hover is not a physical column");

  const idOffset =
    "select ba.BillingAddressId from BillingAddresses AS ba".indexOf(
      "BillingAddressId",
    ) + 3;
  const idSql = "select ba.BillingAddressId from BillingAddresses AS ba";
  const idModel = analyzeDocumentSemantics(idSql, idOffset, catalog);
  const idTarget = resolveSemanticHoverTarget(
    idSql,
    idOffset,
    idModel,
    catalog,
  );
  assert.ok(idTarget);
  assert.deepEqual(idTarget.candidate.keyRoles, ["PK"]);
  assert.match(candidateDocumentationMarkdown(idTarget.candidate), /PK/);
});

test("semantic hover fails closed without catalog metadata", () => {
  const offset = sql.indexOf("BillingAddressText") + 3;
  const model = analyzeDocumentSemantics(sql, offset);
  assert.equal(
    resolveSemanticHoverTarget(sql, offset, model, undefined),
    undefined,
  );
});

test("semantic hover resolves a physical table reference", () => {
  const offset = sql.indexOf("BillingAddresses") + 3;
  const model = analyzeDocumentSemantics(sql, offset, catalog);
  const target = resolveSemanticHoverTarget(sql, offset, model, catalog);
  assert.ok(target);
  assert.equal(target.candidate.kind, "table");
  assert.equal(target.candidate.name, "BillingAddresses");
  assert.match(
    candidateDocumentationMarkdown(target.candidate),
    /IntelliSenseLab\.billing\.BillingAddresses/,
  );
});

test("unqualified column hover resolves a unique visible owner and fails closed when ambiguous", () => {
  const uniqueSql = [
    "select BillingAddressText",
    "from billing.BillingAddresses AS ba",
  ].join("\n");
  const uniqueOffset = uniqueSql.indexOf("BillingAddressText") + 3;
  const uniqueModel = analyzeDocumentSemantics(
    uniqueSql,
    uniqueOffset,
    catalog,
  );
  const unique = resolveSemanticHoverTarget(
    uniqueSql,
    uniqueOffset,
    uniqueModel,
    catalog,
  );
  assert.ok(unique);
  assert.equal(unique.candidate.name, "BillingAddressText");
  assert.equal(unique.candidate.sourceObject?.name, "BillingAddresses");

  const ambiguousSql = [
    "select BillingAddressId",
    "from billing.BillingAddresses AS ba",
    "join billing.BillingAddresses AS bb ON bb.BillingAddressId = ba.BillingAddressId",
  ].join("\n");
  const ambiguousOffset = ambiguousSql.indexOf("BillingAddressId") + 3;
  const ambiguousModel = analyzeDocumentSemantics(
    ambiguousSql,
    ambiguousOffset,
    catalog,
  );
  assert.equal(
    resolveSemanticHoverTarget(
      ambiguousSql,
      ambiguousOffset,
      ambiguousModel,
      catalog,
    ),
    undefined,
    "an ambiguous unqualified column must not guess a RowSource",
  );
});

test("schema-qualified source names resolve to their object", () => {
  const qualifiedSql = "select * from billing.BillingAddresses";
  const offset = qualifiedSql.lastIndexOf("BillingAddresses") + 3;
  const model = analyzeDocumentSemantics(qualifiedSql, offset, catalog);
  const target = resolveSemanticHoverTarget(
    qualifiedSql,
    offset,
    model,
    catalog,
  );
  assert.ok(target);
  assert.equal(target.candidate.kind, "table");
  assert.equal(target.candidate.name, "BillingAddresses");
});
