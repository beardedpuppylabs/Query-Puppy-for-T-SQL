import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_FORMATTING_INDENT_WIDTH,
  formatFormattingDocument,
  formatFormattingRange,
  formatFormattingUnit,
} from "../src/formatting/SqlFormattingEngine.js";
import { scanFormattingSql } from "../src/formatting/LosslessSqlScanner.js";

const formattedUnit = (sql: string): string => {
  const result = formatFormattingUnit(sql);
  if (!result.ok) assert.fail(result.reason);
  return result.text;
};

const nonWhitespaceTokens = (sql: string): string[] => {
  const scan = scanFormattingSql(sql);
  assert.equal(scan.ok, true);
  return scan.tokens
    .filter((token) => token.kind !== "whitespace")
    .map((token) => `${token.kind}:${token.text}`);
};

test("formatting keeps every non-whitespace token and only changes layout", () => {
  const sql =
    "select a.Id,b.Name,case when a.Active=1 then N'ja' else N'nein' end as State from dbo.Accounts as a left join dbo.Names as n on n.Id=a.Id where a.Id>=@minimum and a.Code<>N'A''B' order by b.Name,a.Id;";
  const output = formattedUnit(sql);
  assert.deepEqual(nonWhitespaceTokens(output), nonWhitespaceTokens(sql));
  assert.equal(
    output,
    [
      "select a.Id, b.Name, case when a.Active = 1 then N'ja' else N'nein' end as State",
      "from dbo.Accounts as a",
      "left join dbo.Names as n",
      "on n.Id = a.Id",
      "where a.Id >= @minimum and a.Code <> N'A''B'",
      "order by b.Name, a.Id;",
    ].join("\n"),
  );
});

test("formatting places top-level clauses on their own lines and keeps calls tight", () => {
  assert.equal(
    formattedUnit(
      "select count(*),max(a.Value) from dbo.Accounts as a where exists(select 1 from dbo.Child as c where c.Id=a.Id);",
    ),
    [
      "select count(*), max(a.Value)",
      "from dbo.Accounts as a",
      "where exists (select 1 from dbo.Child as c where c.Id = a.Id);",
    ].join("\n"),
  );
});

test("formatting preserves comments, protected text, and CRLF line endings", () => {
  const sql =
    "select a,b -- keep this comment\r\nfrom dbo.[Odd Name] as a /* inline */ where a.Value=N'Grüße  SQL'";
  const output = formattedUnit(sql);
  assert.equal(/(^|[^\r])\n/.test(output), false);
  assert.match(output, /-- keep this comment\r\n/);
  assert.match(output, /\/\* inline \*\//);
  assert.match(output, /N'Grüße {2}SQL'/);
  assert.deepEqual(nonWhitespaceTokens(output), nonWhitespaceTokens(sql));
});

test("formatting applies the configured indentation width to nested lines", () => {
  const nested = "select a\nfrom t\nwhere a in (\nselect b\nfrom u\n)";
  const twoText = formattedUnitWithIndent(nested, 2);
  const fourText = formattedUnitWithIndent(nested, 4);
  assert.match(twoText, /\n\s{2}select b/);
  assert.match(fourText, /\n\s{4}select b/);
  assert.equal(DEFAULT_FORMATTING_INDENT_WIDTH, 4);
});

const formattedUnitWithIndent = (sql: string, indentWidth: number): string => {
  const result = formatFormattingUnit(sql, { indentWidth });
  if (!result.ok) assert.fail(result.reason);
  return result.text;
};

test("formatting declines an unsupported indentation width", () => {
  const result = formatFormattingUnit("select 1", { indentWidth: 0 });
  assert.equal(result.ok, false);
});

test("document formatting edits only prepared supported units and keeps declined regions", () => {
  const source = [
    "select 1 as Before,2 as Other;",
    "GO",
    "CREATE PROCEDURE dbo.p AS BEGIN SELECT 1; END;",
    "GO",
    "select a,b from dbo.T as t where t.Id=1;",
  ].join("\n");
  const result = formatFormattingDocument(source);
  if (!result.ok) assert.fail(result.reason);
  assert.equal(result.edits.length, 2);
  assert.equal(result.skipped.length, 0);
  const edits = result.edits;
  const applied = edits
    .slice()
    .reverse()
    .reduce(
      (text, edit) =>
        text.slice(0, edit.range.start) +
        edit.text +
        text.slice(edit.range.end),
      source,
    );
  assert.match(applied, /select a, b\nfrom dbo\.T as t\nwhere t\.Id = 1;/);
  assert.match(
    applied,
    /CREATE PROCEDURE dbo\.p AS BEGIN SELECT 1; END;/,
    "declined procedural regions must keep their exact bytes",
  );
});

test("range formatting accepts exactly one complete supported unit", () => {
  const source = "select a,b from dbo.T as t where t.Id=1;";
  const result = formatFormattingRange(source, {
    start: 0,
    end: source.length,
  });
  if (!result.ok) assert.fail(result.reason);
  assert.equal(
    result.edits[0]?.text,
    "select a, b\nfrom dbo.T as t\nwhere t.Id = 1;",
  );

  const nested =
    "SELECT q.Id FROM (SELECT Id,Name FROM dbo.T WHERE Active=1) AS q;";
  const innerStart = nested.indexOf("SELECT Id");
  const innerEnd = nested.indexOf(") AS q") + 1;
  const declined = formatFormattingRange(nested, {
    start: innerStart,
    end: innerEnd,
  });
  if (declined.ok) assert.fail("nested range must be declined");
  assert.match(
    declined.reason,
    /not exactly one complete supported top-level formatting unit/,
  );
});

test("formatting is idempotent", () => {
  const sql =
    "select a.Id,b.Name from dbo.Accounts as a left join dbo.Names as n on n.Id=a.Id where a.Id>=1 order by b.Name;";
  const once = formattedUnit(sql);
  assert.equal(formattedUnit(once), once);
});
