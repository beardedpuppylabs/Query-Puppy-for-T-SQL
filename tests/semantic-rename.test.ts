import assert from "node:assert/strict";
import test from "node:test";
import { analyzeDocumentSemantics } from "../src/parser/DocumentSemanticAnalyzer.js";
import { semanticSymbolAtOffset } from "../src/parser/DocumentSemanticSymbols.js";
import {
  planDocumentSemanticRename,
  validateDocumentSemanticRenameName,
} from "../src/navigation/DocumentSemanticRename.js";

/** Resolves the symbol occurrence for the first exact spelling of `name`. */
const occurrenceFor = (sql: string, name: string) => {
  const start = sql.indexOf(name);
  assert.ok(start >= 0, `missing ${name}`);
  for (let offset = start; offset < start + name.length; offset++) {
    const model = analyzeDocumentSemantics(sql, offset);
    const occurrence = semanticSymbolAtOffset(
      model.documentLocalSymbols,
      offset,
    );
    if (occurrence) return { model, occurrence };
  }
  assert.fail(`expected a symbol occurrence for ${name}`);
};

const plan = (sql: string, name: string, newName: string) =>
  planDocumentSemanticRename(
    sql,
    occurrenceFor(sql, name).model.documentLocalSymbols,
    occurrenceFor(sql, name).occurrence.symbol,
    newName,
  );

const successfulPlan = (sql: string, name: string, newName: string) => {
  const result = plan(sql, name, newName);
  if (!result.ok) assert.fail(result.reason);
  return result;
};

const rejectedPlan = (sql: string, name: string, newName: string) => {
  const result = plan(sql, name, newName);
  if (result.ok) assert.fail(`expected rename of ${name} to be rejected`);
  return result;
};

const apply = (
  sql: string,
  edits: readonly {
    readonly range: { readonly start: number; readonly end: number };
    readonly text: string;
  }[],
): string =>
  [...edits]
    .sort((left, right) => right.range.start - left.range.start)
    .reduce(
      (text, edit) =>
        text.slice(0, edit.range.start) +
        edit.text +
        text.slice(edit.range.end),
      sql,
    );

test("rename updates every occurrence of one alias and nothing else", () => {
  const sql = [
    "SELECT ba.Id",
    "FROM dbo.BillingAddresses AS ba",
    "WHERE ba.Id > 0;",
  ].join("\n");
  const result = successfulPlan(sql, "ba", "addr");
  assert.equal(result.placeholder, "ba");
  assert.equal(result.edits.length, 3);
  assert.equal(
    apply(sql, result.edits),
    [
      "SELECT addr.Id",
      "FROM dbo.BillingAddresses AS addr",
      "WHERE addr.Id > 0;",
    ].join("\n"),
  );
});

test("rename keeps shadowed nested aliases untouched", () => {
  const sql = [
    "SELECT c.Id",
    "FROM dbo.Customers AS c",
    "WHERE EXISTS (",
    "    SELECT 1 FROM dbo.Orders AS c WHERE c.Id > 0",
    ");",
  ].join("\n");
  const applied = apply(sql, successfulPlan(sql, "c", "cust").edits);
  assert.match(applied, /FROM dbo\.Customers AS cust/);
  assert.match(applied, /SELECT cust\.Id/);
  assert.match(
    applied,
    /SELECT 1 FROM dbo\.Orders AS c WHERE c\.Id > 0/,
    "the shadowing nested alias must keep its own name",
  );
});

test("rename handles local variables and rejects invalid variable names", () => {
  const sql = "DECLARE @count int = 1;\nSELECT @count, @count + 1;";
  const result = successfulPlan(sql, "@count", "@total");
  assert.equal(
    apply(sql, result.edits),
    "DECLARE @total int = 1;\nSELECT @total, @total + 1;",
  );

  assert.match(
    rejectedPlan(sql, "@count", "total").reason,
    /must start with @/,
  );
});

test("rename rejects collisions in the same scope", () => {
  const sql = [
    "SELECT a.Id",
    "FROM dbo.T AS a",
    "JOIN dbo.U AS b ON b.Id = a.Id;",
  ].join("\n");
  assert.match(
    rejectedPlan(sql, "a", "b").reason,
    /already declared in this scope/,
  );
});

test("rename fails closed for physical objects, unresolved and unsupported names", () => {
  const physical = "SELECT x FROM dbo.Accounts AS a;";
  const offset = physical.indexOf("dbo") + 1;
  const model = analyzeDocumentSemantics(physical, offset);
  assert.equal(
    semanticSymbolAtOffset(model.documentLocalSymbols, offset),
    undefined,
    "physical objects have no document-local symbol identity",
  );

  for (const [name, reason] of [
    ["", /empty/],
    [" a", /leading or trailing space/],
    ["a\nb", /multiple lines/],
    ["a b", /plain identifier/],
    ["[x]", /plain identifier/],
  ] as const) {
    const validation = validateDocumentSemanticRenameName(
      "rowSourceAlias",
      name,
    );
    if (validation.ok) assert.fail(`${name} must be rejected`);
    assert.match(validation.reason, reason);
  }
});

test("rename of an already-matching name is a no-op", () => {
  const sql = "SELECT c.Id FROM dbo.Customers AS c;";
  assert.deepEqual(successfulPlan(sql, "c", "C").edits, []);
});

test("delimited alias declarations keep delimiters in the replacement", () => {
  const sql = "SELECT [my alias].Id FROM dbo.T AS [my alias];";
  const { model, occurrence } = occurrenceFor(sql, "[my alias]");
  const result = planDocumentSemanticRename(
    sql,
    model.documentLocalSymbols,
    occurrence.symbol,
    "renamed alias",
  );
  if (result.ok) assert.fail("spaces are not a plain identifier");
  assert.match(result.reason, /plain identifier/);
});
