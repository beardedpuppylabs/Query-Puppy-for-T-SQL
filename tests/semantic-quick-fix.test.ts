import assert from "node:assert/strict";
import test from "node:test";
import { collectHighConfidenceDocumentIssues } from "../src/parser/DocumentSemanticDiagnostics.js";
import {
  DUPLICATE_ALIAS_DIAGNOSTIC_CODE,
  planDuplicateAliasQuickFix,
} from "../src/navigation/DocumentSemanticQuickFix.js";

const duplicateAliasSql = [
  "SELECT a.Id, b.Id",
  "FROM dbo.Accounts AS a",
  "JOIN dbo.Orders AS a ON b.Id = b.Id",
  "WHERE a.Id > 0;",
].join("\n");

const ambiguousOnSql = [
  "SELECT a.Id, b.Id",
  "FROM dbo.Accounts AS a",
  "JOIN dbo.Orders AS a ON a.Id = a.Id;",
].join("\n");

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

test("QP1003 offers a rename fix for the additional alias only", () => {
  const issues = collectHighConfidenceDocumentIssues(duplicateAliasSql);
  const duplicate = issues.find(
    (issue) => issue.code === DUPLICATE_ALIAS_DIAGNOSTIC_CODE,
  );
  assert.ok(duplicate, "the duplicate alias must be reported");
  const fix = planDuplicateAliasQuickFix(duplicateAliasSql, duplicate.range);
  assert.ok(fix, "a deterministic fix must be available");
  assert.equal(fix.title, "Rename alias to 'a2'");
  const applied = apply(duplicateAliasSql, fix.edits);
  assert.equal(
    applied,
    [
      "SELECT a.Id, b.Id",
      "FROM dbo.Accounts AS a",
      "JOIN dbo.Orders AS a2 ON b.Id = b.Id",
      "WHERE a2.Id > 0;",
    ].join("\n"),
    "only the second declaration and the references it unambiguously shadows may change",
  );
});

test("QP1003 offers no fix when its own ON condition is ambiguous", () => {
  const duplicate = collectHighConfidenceDocumentIssues(ambiguousOnSql).find(
    (issue) => issue.code === DUPLICATE_ALIAS_DIAGNOSTIC_CODE,
  );
  assert.ok(duplicate);
  assert.equal(
    planDuplicateAliasQuickFix(ambiguousOnSql, duplicate.range),
    undefined,
    "a same-name reference inside the declaring ON condition must not be guessed",
  );
});

test("QP1003 fix proposals skip names that are already taken", () => {
  const sql = [
    "SELECT a.Id, b.Id, a2.Id",
    "FROM dbo.Accounts AS a",
    "JOIN dbo.Orders AS b ON b.Id = a.Id",
    "JOIN dbo.Notes AS a ON a.Id = b.Id;",
  ].join("\n");
  const duplicate = collectHighConfidenceDocumentIssues(sql).find(
    (issue) => issue.code === DUPLICATE_ALIAS_DIAGNOSTIC_CODE,
  );
  assert.ok(duplicate);
  // The ambiguous ON condition prevents a fix here, so a safe sibling case proves the
  // proposal skips names already used as qualifiers.
  assert.equal(planDuplicateAliasQuickFix(sql, duplicate.range), undefined);
  const safeSql = [
    "SELECT a.Id, b.Id, a2.Id",
    "FROM dbo.Accounts AS a",
    "JOIN dbo.Orders AS b ON b.Id = a.Id",
    "JOIN dbo.Notes AS a ON b.Id = b.Id",
    "WHERE a2.Id > 0;",
  ].join("\n");
  const safeDuplicate = collectHighConfidenceDocumentIssues(safeSql).find(
    (issue) => issue.code === DUPLICATE_ALIAS_DIAGNOSTIC_CODE,
  );
  assert.ok(safeDuplicate);
  const fix = planDuplicateAliasQuickFix(safeSql, safeDuplicate.range);
  assert.ok(fix);
  assert.notEqual(fix.title, "Rename alias to 'a2'");
  assert.match(fix.title, /^Rename alias to 'a\d+'$/);
});

test("the quick fix fails closed for non-QP1003 ranges and unrenameable positions", () => {
  const physical = "SELECT x FROM dbo.Accounts AS a;";
  assert.equal(
    planDuplicateAliasQuickFix(physical, {
      start: physical.indexOf("Accounts"),
      end: physical.indexOf("Accounts") + "Accounts".length,
    }),
    undefined,
  );
  assert.equal(
    planDuplicateAliasQuickFix(physical, { start: 0, end: 0 }),
    undefined,
  );
  assert.equal(
    planDuplicateAliasQuickFix(physical, { start: -1, end: 4 }),
    undefined,
  );
});
