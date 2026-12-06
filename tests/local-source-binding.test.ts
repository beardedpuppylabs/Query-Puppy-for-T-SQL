import assert from "node:assert/strict";
import test from "node:test";
import { createCandidates } from "../src/completion/CandidateFactory.js";
import { DatabaseIndex } from "../src/metadata/DatabaseIndex.js";
import type {
  DatabaseMetadata,
  SqlType,
} from "../src/metadata/MetadataModels.js";
import { resolveSqlContext } from "../src/parser/SqlContextResolver.js";

const type: SqlType = { name: "int" };
const column = (name: string, ordinal: number) => ({
  name,
  normalizedName: name.toLowerCase(),
  type,
  nullable: false,
  ordinal,
});

const metadata: DatabaseMetadata = {
  database: "Db",
  schemas: ["billing", "reporting", "dbo"],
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
        column("BillingEmailAddress", 2),
      ],
    },
    {
      id: 2,
      schema: "reporting",
      name: "BillingAddresses",
      normalizedName: "billingaddresses",
      kind: "view",
      parameters: [],
      columns: [column("ReportingBillingAddressId", 1)],
    },
    {
      id: 3,
      schema: "dbo",
      name: "Source",
      normalizedName: "source",
      kind: "table",
      parameters: [],
      columns: [column("Id", 1), column("ProjectedColumn", 2)],
    },
  ],
};
const index = new DatabaseIndex(metadata);
const scope = {
  activeDatabase: metadata.database,
  indexes: new Map([[metadata.database.toLowerCase(), index]]),
};
const members = (sql: string, cursor = sql.length): string[] =>
  createCandidates(resolveSqlContext(sql, cursor), scope).map(
    (candidate) => candidate.name,
  );

test("contract: a qualified physical source never binds to a same-named local source", () => {
  const sql = [
    "WITH BillingAddresses AS (SELECT Id, ProjectedColumn FROM dbo.Source)",
    "SELECT ba.",
    "FROM billing.BillingAddresses AS ba;",
  ].join("\n");
  const cursor = sql.indexOf("ba.") + 3;
  assert.deepEqual(members(sql, cursor).sort(), [
    "BillingAddressId",
    "BillingEmailAddress",
  ]);
});

test("contract: an unqualified local source keeps its own projections", () => {
  const sql = [
    "WITH BillingAddresses AS (SELECT Id, ProjectedColumn FROM dbo.Source)",
    "SELECT ba.",
    "FROM BillingAddresses AS ba;",
  ].join("\n");
  const cursor = sql.indexOf("ba.") + 3;
  assert.deepEqual(
    members(sql, cursor).sort(),
    ["Id", "ProjectedColumn"],
    "a CTE must not be rebound to a same-named physical table",
  );
});

test("contract: schema qualification selects exactly one same-named object", () => {
  const billing = "SELECT ba. FROM billing.BillingAddresses AS ba";
  assert.deepEqual(members(billing, billing.indexOf("ba.") + 3).sort(), [
    "BillingAddressId",
    "BillingEmailAddress",
  ]);
  const reporting = "SELECT ba. FROM reporting.BillingAddresses AS ba";
  assert.deepEqual(members(reporting, reporting.indexOf("ba.") + 3), [
    "ReportingBillingAddressId",
  ]);
});

test("contract: an ambiguous unqualified physical name still fails closed", () => {
  const sql = "SELECT ba. FROM BillingAddresses AS ba";
  assert.deepEqual(members(sql, sql.indexOf("ba.") + 3), []);
});

test("contract: physical relations rank before schemas and databases in row-source completion", () => {
  const sql = "SELECT * FROM Bill";
  const candidates = createCandidates(resolveSqlContext(sql), scope);
  const kinds = candidates.map((candidate) => candidate.kind);
  const firstSchema = kinds.findIndex(
    (kind) => kind === "schema" || kind === "database",
  );
  const lastRelation = kinds.reduce(
    (last, kind, index) =>
      ["table", "view", "tableValuedFunction", "synonym"].includes(kind)
        ? index
        : last,
    -1,
  );
  assert.ok(lastRelation >= 0, "relations must be offered");
  if (firstSchema >= 0)
    assert.ok(
      lastRelation < firstSchema,
      `relations must rank before schemas/databases, got ${JSON.stringify(kinds)}`,
    );
});
