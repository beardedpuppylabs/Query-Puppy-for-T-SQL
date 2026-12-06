# Completion Pipeline

## Purpose

This document defines how Query Puppy for T-SQL turns semantic SQL state into
native VS Code/VSCodium CompletionItems.

The central goal is to prevent context-specific completion paths from duplicating
semantic or presentation logic.

Type normalization and compatibility are defined in the
[SQL Type System](TYPE_SYSTEM.md). Query visibility and metadata ownership are
defined in [Architecture](ARCHITECTURE.md). Verification expectations are in
[Testing Strategy](TESTING.md).

## Pipeline

Conceptually:

    cursor position
        ->
    completion context
        ->
    visible semantic sources
        ->
    semantic candidates
        ->
    Contains filtering
        ->
    optional expected-type classification
        ->
    semantic ranking / grouping
        ->
    deterministic sorting
        ->
    canonical CompletionItem materialization

Presentation is the final stage.

Presentation must not drive semantic resolution.

## Semantic candidates

A CompletionCandidate should retain the canonical information needed for later
materialization.

A physical-column candidate must retain lossless access to its canonical physical
column metadata.

Do not flatten it into only:

    name
    type

if this loses:

- nullability
- PK
- UQ
- FK
- relationship metadata
- source identity
- constraint metadata
- documentation

Batch-local scalar-variable candidates retain their declared name and known SQL
type. They are a distinct semantic kind from physical columns, RowSources,
procedures, and keywords. Table variables remain RowSources rather than scalar
expression candidates.

## Matching contract

Matching is case-insensitive contiguous Contains.

Examples:

    address

matches:

    BillingAddressId
    PrimaryAddressId
    ShippingAddressId

Matching is not fuzzy.

Do not introduce:

- StartsWith-only behavior
- prefix bonuses
- substring-position bonuses

An explicit exact-match priority may remain.

## Native Suggest Widget filtering

The semantic layer always returns the complete contiguous-Contains candidate set.
Native filtering must not reduce it back to a prefix-only set.

VS Code's `editor.suggest.matchOnWordStartOnly` defaults to `true`, which requires
the first typed character to match on a word start (word beginning, camelCase
boundary, or after a separator). That native rule would hide legitimate mid-word
Contains matches such as `ustomer` in `CustomerId`.

Query Puppy therefore contributes a SQL language-scoped default:

    "[sql]": { "editor.suggest.matchOnWordStartOnly": false }

This is a supported public configuration default and applies to every SQL document,
so no completion context can silently fall back to prefix-only behavior. Do not
remove it, and do not replace it with a custom popup, a webview, or private
editor APIs.

`filterText` mirrors the semantic Contains source: the candidate's `searchText`
when it has one, otherwise its exact name. Physical columns always keep their
complete identifier. That keeps the native re-filter and highlight aligned with
the text the semantic layer actually matched, including alias, duplicate-name, and
JOIN-predicate search text.

The native Suggest Widget sorts the already-visible items by its own match score.
That is presentation only: the semantic candidate set, `filterText`, `insertText`,
group membership, and preselection remain authoritative, and within an equivalent
semantic tier the semantic ordering is still deterministic. The native score order
may differ from `sortText` order; do not compensate by weakening the Contains
contract or by hiding candidates.

## Filtering order

Contains filtering happens before type compatibility grouping.

If:

    c.address

leaves only compatible bigint members, do not create irrelevant empty groups.

## Explicit qualifier resolution

For:

    c.fragment

resolve `c` first.

Then filter only members of `c`.

Do not search unrelated sources after an explicit qualifier has resolved.

## Candidate ordering

Ordering is deterministic.

Without ExpectedType:

    existing exact-match priority
        ->
    existing semantic tier
        ->
    scope tier
        ->
    alphabetical name

The exact implemented sort-key shape may differ, but equivalent candidates remain
alphabetical.

When no ExpectedType exists, type compatibility must not participate at all.

## Type-aware ordering

When a reliable ExpectedType exists:

    existing exact textual priority
        ->
    type compatibility tier
        ->
    semantic tier
        ->
    scope tier
        ->
    alphabetical

Compatibility is ranking, not normal hard filtering.

Apparently incompatible visible expressions remain available lower in the list.

## User-facing type groups

When several compatibility tiers materially affect ordering, decorative headers may
be emitted.

Preferred user-facing groups:

    Type match · <expected type>
    Compatible <family>
    Other visible columns

Do not expose internal enum names merely because they exist.

Equivalent candidates inside a group remain alphabetical.

## Group headers

Group headers are presentation-only CompletionItems.

They:

- insert nothing
- are not semantic SQL candidates
- are not preselected over a real candidate
- do not participate in star expansion
- do not become RowSources
- do not enter type inference
- do not count as semantic columns in tests

If only one meaningful group survives filtering, omit unnecessary headers.

## Materialization rule

Final native CompletionItems are created only after semantic ranking/grouping.

Type grouping must not create its own stripped physical-column CompletionItems.

Conceptually:

    candidates
        ->
    classify/rank
        ->
    canonical item factory

not:

    candidates
        ->
    special type-aware CompletionItems
        ->
    different formatter

## Physical-column invariant

Given the same physical column, ordinary and grouped completion must produce
equivalent:

- semantic name
- filterText
- final syntax after acceptance for the same completion shape
- role metadata
- datatype
- nullability
- documentation
- constraint/FK information
- physical-row formatting

Only ranking/group placement may differ.

This is a critical regression invariant.

## Row-source ordering

Unqualified `FROM`/`JOIN`/`APPLY` completion ranks physical relations first:

    table
    view
    tableValuedFunction
    synonym

Local semantic sources follow:

    cte
    tempTable
    tableVariable
    derivedTable
    values
    inserted
    deleted

Schemas and databases rank last so they never displace objects. `Database.` is a
schema position and keeps schemas primary, and `Database.Schema.` stays strict.

Unqualified object completion qualifies every non-`dbo` schema. SQL Server resolves
a bare object name through the current default schema, so only `dbo` may omit its
schema. A custom-schema candidate displays and inserts `schema.object`; its
`filterText` still contains the bare object name, so typing the object name or the
schema fragment keeps matching it. Duplicate names across schemas stay fully
qualified for deterministic disambiguation.

## Source binding

A qualified physical reference binds only to that exact schema. It never resolves to
a same-named CTE, temp table, or table variable, and a document-local source is never
rebound to a same-named physical object: its own projections are authoritative.
An unqualified physical name binds only when exactly one compatible object exists;
multiple schema matches fail closed.

## Canonical physical-column item factory

There should be one authoritative physical-column CompletionItem builder.

All physical-column contexts use it, including:

- `alias.`
- WHERE
- ON
- UPDATE RHS
- INSERT SELECT
- function arguments
- correlated outer-member completion
- type-aware grouped completion

Do not create context-specific physical-column factories.

## Physical-column display

Physical columns use a compact deterministic row.

Conceptually:

    Name[32]   Role   Type   Nullability

The visible name slot is:

    NAME_WIDTH = 32

Names longer than this may be shortened with a presentation-only ellipsis.

Example:

Real:

    VeryLongERPBusinessTransactionPostingReferenceIdentifier

Visible:

    VeryLongERPBusinessTransacti…

The precise visible string must obey the configured total name-slot width.

## Complete semantic name

Visible truncation must never change:

- filterText
- insertText
- Contains source
- sort source
- semantic object name
- documentation name

Accepting the candidate inserts the complete SQL identifier.

## Roles

Role display uses one canonical formatter.

Order:

    PK
    UQ
    FK

Examples:

    PK
    UQ
    FK
    PK·FK
    UQ·FK
    PK·UQ·FK

Grouped and ungrouped physical completion use the same formatter.

## SQL type display

Physical rows and group headers use the same canonical SQL declaration formatter.

Valid examples:

    int
    bigint
    varchar(50)
    nvarchar(200)
    decimal(38,18)
    datetime2(3)
    datetimeoffset(7)
    uniqueidentifier
    varbinary(max)

Invalid examples caused by leaking normalized internal metadata:

    bigint(19,0)
    uniqueidentifier(16)

## Nullability

Display:

    NULL
    NOT NULL

Nullability affects presentation and semantic metadata but is not currently an
aggressive completion filter.

## Documentation

Physical-column documentation is generated from canonical metadata.

It should include where applicable:

- complete column name
- complete datatype
- nullability
- roles
- PK/UQ names
- unique-index information
- filtered-index information
- FK relationship names
- FK targets
- referential actions
- composite mapping information

Long identifiers may be wrapped in documentation.

Documentation wrapping is presentation only.

## Display vs insertion

A displayed physical row may contain:

- padding
- role labels
- datatype
- nullability
- ellipsis

Therefore `filterText` and `insertText` must be set explicitly to the complete
semantic identifier or the syntax-aware qualified expression described below.
`filterText` uses the candidate's semantic Contains source, which is the exact
complete identifier unless the candidate carries additional normalized search text.

Do not rely on the formatted display label as the insertion value.

When an unqualified semantic column is owned by a RowSource with an explicit alias,
its insertion text is `<alias>.<column>`. The candidate retains the owning QueryScope
binding, so same-name columns from different aliases remain distinct. When the user
already typed `alias.` or `alias.fragment`, only the member fragment is replaced and
the existing qualifier is not duplicated. Unaliased sources and projection aliases
retain bare insertion. Syntax-restricted targets such as an `UPDATE SET` left-hand
side also remain bare; legal expression RHS candidates use their explicit alias.

## Scope ranking

Local scope members rank according to the project's semantic scope rules.

Correlated outer members may be visible when legal.

Sibling aliases are not visible.

Type compatibility must not break these scope boundaries.

## JOIN predicate candidates

Complete relationship-based JOIN predicates are semantic expression candidates, not
physical column members. They retain their canonical relationship, including
provenance and confidence, rather than carrying the physical catalog record or
project definition as a parallel semantic edge.

At an empty relevant ON position, a declared-FK, explicit project relationship,
qualifying learned relationship, or bounded heuristic relationship predicate may
outrank ordinary column expressions.

The same relationship candidates are available at a new predicate position after a
top-level `AND` or `OR` in the current ON expression. Completed equality mappings are
identified from resolved alias/column token pairs in either operand order. A mapping
already present in source SQL is removed from the candidate; a composite relationship
therefore inserts only its missing mappings and disappears when all mappings are
represented. The unfinished current predicate is excluded from used-mapping analysis,
and accepting a full predicate replaces that current fragment rather than duplicating
its qualifier.
Trust order is DeclaredForeignKey/Authoritative, UserConfirmed/Confirmed,
ProjectDefined/Confirmed, LearnedFromQuery/StrongEvidence, then
HeuristicCandidate/Candidate. Native
detail/documentation distinguishes `FK JOIN`, `User-confirmed relationship JOIN`,
`Project relationship JOIN`, `Learned relationship JOIN`, and
`Heuristic relationship JOIN`; logical relationship documentation lists the explicit
mappings and states that it is not a SQL Server foreign key. Learned documentation also
explains repeated JOIN usage and shows the aggregate observation count and
StrongEvidence confidence, never internal occurrence fingerprints. Heuristic
documentation shows the actual complete-key, compatible-type, target-aware-name, and
composite-context evidence evaluated by the policy, Candidate confidence, and the fact
that acceptance neither confirms nor persists it.

Heuristic predicate generation is invoked only here, after the current right and one
visible left RowSource have resolved to physical tables in the same `DatabaseIndex`.
The pure policy considers that pair in both directions and returns zero or one canonical
Relationship. It requires exactly one complete qualifying unfiltered PK/UQ mapping,
known compatible types, at least one exact target-object-plus-key-column source name,
and no ambiguity. Same-name columns may complete a composite key only beside the
target-aware mapping. Any stronger relationship for the pair suppresses the fallback.
The result uses the existing predicate renderer; there is no heuristic-specific JOIN
parser or generator.

Type-aware member ranking applies normally once the developer explicitly writes an
operand such as:

    ON o.CustomerId = c.

When both operands resolve to physical columns, production relationship mappings may
break a tie among otherwise equivalent type-compatible member candidates according to
the same trust order. Only the column paired with the resolved opposite operand
receives the contextual advantage. This does not create a separate visible group, use
name/type heuristics, or affect ordinary member completion outside a comparison.

## JOIN source candidates

At JOIN source positions, enabled authoritative declared-FK, confirmed UserConfirmed,
confirmed ProjectDefined relationships, and qualifying LearnedFromQuery relationships
may influence semantic ranking after Contains filtering. Declared FKs rank above
user-confirmed relationships, which rank above manually authored project relationships,
which rank above learned StrongEvidence.

The Phase E2 pure policy admits a learned relationship only at the fixed threshold of
three independently deduplicated observations and only after current canonical
metadata validation. The workspace overlay is cached by evidence and base-index
identity; it is invalidated by evidence changes/clear, project relationship changes,
or catalog replacement. The CandidateFactory consumes the resulting canonical
`Relationship` exactly like other relationship sources and never reads evidence files.
Accepting a CompletionItem does not persist or confirm the edge.

Heuristic candidates remain excluded from JOIN source candidates and related-object
ranking. They are evaluated only after both endpoint tables have already been selected.

Contains filtering remains intact.

Multiple FKs must not duplicate the same table source candidate.

## RowSource completion

FROM/JOIN source completion may include context-appropriate:

- schemas
- tables
- views
- TVFs
- local RowSources

`FROM`/`JOIN`/`APPLY` bindings, `MERGE` target and `USING` sources, and
comma-separated source lists all produce canonical RowSources. A comma at
source-list depth introduces another source exactly like a repeated introducer, so
member completion, wildcard expansion, and alias diagnostics see every source.

At an unqualified physical-object position, same-named compatible objects from
different schemas remain distinct canonical candidates. A candidate from a custom
schema always displays and inserts `schema.object`, because SQL Server resolves a
bare name through the current default schema; only `dbo` may stay concise. An
already schema-qualified context displays and inserts only the object member.
Downstream unqualified catalog binding is unique-or-unresolved: zero or
multiple compatible matches never bind to metadata order. When an explicit alias or
unaliased qualifier refers to such an ambiguous source, completion stays fail-closed
and a version-deduplicated native status-bar message asks the user to add the schema.

Do not reuse physical-column formatting for mixed object domains.

Smart Alias Suggestions begin only after the RowSource identifier is syntactically
complete and the cursor is in a legal alias position, either after separating
whitespace or after `AS` and separating whitespace. While the cursor remains part
of the identifier token, normal RowSource completion remains active even when the
typed text exactly matches a catalog object. An already supplied alias ends the
alias-suggestion phase.

Alias eligibility is derived from SQL token boundaries, not catalog candidate
cardinality. Alias generation and deterministic collision fallback use the resolved
semantic object name and visible QueryScope.

The alias CompletionItem uses a compact native label such as `AS bp`, a description
such as `alias for BelegePositionen`, a schema-qualified detail such as
`alias for qpacc.BelegePositionen`, and the native local-binding/variable kind. At
a completed RowSource it inserts `AS bp` as plain text at an empty cursor range. If
the user already typed `AS `, it labels and inserts only `bp`; it never duplicates
the keyword or replaces the RowSource. `filterText` follows the actual displayed
and inserted alias text. Typing the whitespace that establishes a legal alias
position may open the native Suggest Widget. This automatic trigger is
limited to syntactically valid, resolved, unaliased RowSources and is synchronized
with the post-edit cursor. The first legal whitespace after the RowSource or
after `AS` is sufficient; a second space must not be required. Arbitrary SQL
whitespace does not trigger it.

All whitespace-driven completion uses one version-bound trigger lifecycle. The
trigger records the edit's resulting document version and expected cursor, waits
for the active editor selection to reflect that edit, resolves the semantic domain
from that current state, closes any Suggest session that belongs to the previous
phase, and invokes native Suggest once. A later document version, active-editor
change, or cursor move cancels the pending trigger. Automatic completion therefore
uses the same provider/domain as Ctrl+Space at the same final version and position;
it does not retry through arbitrary timing delays.

## DML target candidates

`UPDATE`, `INSERT INTO`, and `DELETE FROM` target positions use a distinct target
domain instead of ordinary expression completion. They expose legal target row
sources such as tables, views, synonyms, visible CTEs, temp tables, and table
variables, with normal Contains filtering and schema/database qualification.

This target domain is separate from DML expression and column phases. `UPDATE SET`
target-column completion, assignment right-hand sides, INSERT column lists,
OUTPUT pseudo sources, DELETE aliases, and EXEC parameter completion continue to
use their existing DML-specific paths.

Completed DML keywords separated from the cursor by whitespace are grammar
context, not identifier search text. Ctrl+Space at an empty target position and
normal suggestion behavior after a typed fragment use this target domain. Query
Puppy deliberately does not force native Suggest at the blank keyword-space
boundary because that command opens every installed completion/snippet provider,
which the extension neither controls nor filters.

## JOIN continuation keyword

Whitespace after a RowSource is resolved into one explicit phase rather than
falling back to generic RowSource discovery:

- completed predicate-bearing JOIN object: Smart Alias first, then `ON`
- explicit `AS`: alias only, because the alias is syntactically required
- completed JOIN alias, with or without `AS`: `ON` only
- completed FROM/APPLY object: Smart Alias only

The predicate-bearing forms are `JOIN`, `INNER JOIN`, `LEFT [OUTER] JOIN`, `RIGHT
[OUTER] JOIN`, and `FULL [OUTER] JOIN`. Accepting `ON` inserts only `ON `; existing
ON expression and FK intelligence then owns the next completion phase. `CROSS
JOIN`, `CROSS APPLY`, and `OUTER APPLY` do not offer ON. Accepting `ON` directly
without an alias keeps the RowSource's shortest legal object qualifier and does
not weaken FK resolution.

## Automatic expression triggers

Typing the whitespace after a completed `JOIN ... ON` may open the native Suggest
Widget for Query Puppy semantic expression candidates. If real FK metadata exists
between the current-right RowSource and legally visible left sources, the usual
FK predicate candidates participate. If no relationship exists, ordinary legal
expression candidates such as aliases and visible columns remain available. The
trigger does not inspect Microsoft completion items and does not infer
relationships from matching names or datatypes.

Typing whitespace after a top-level `AND` or `OR` in that same ON expression uses the
same version-bound trigger lifecycle, but opens Suggest only when an unused
relationship predicate remains. This does not create a general `AND`/`OR` whitespace
trigger outside a recognized JOIN condition.

## Functions and procedures

Functions/procedures use their domain-specific CompletionItem presentation.

Native Signature Help resolves function calls through the shared callable call-site
model. Stored procedures remain a distinct T-SQL invocation shape: the existing DML
analyzer parses normal `EXEC`/`EXECUTE` syntax, including optional return-status
assignment, positional arguments, and named `@parameter =` arguments. The native
Signature Help provider resolves that call against canonical procedure metadata and
preserves declaration order, SQL types, `OUTPUT`, active-parameter selection, and the
`int` return-status contract. A context-aware whitespace fallback is limited to the
first argument position after a resolved procedure name; normal comma triggering
handles later top-level arguments.

Supported SQL Server built-ins are static language candidates in expression
contexts. Scalar, aggregate, window, and expression-like callables use the same
Contains filter, deterministic type ordering, callable presentation, parsed call
site, and semantic deduplication as catalog functions, but they are not database
objects and never appear as RowSources.

An active datepart parameter narrows the domain to the canonical static datepart
grammar values. An unfinished `OVER (` narrows it to `ORDER BY` and `PARTITION BY`;
inside either clause, ordinary QueryScope columns and strict explicit-qualifier
membership resume. These are context domains, not fuzzy keywords mixed into every
expression list. Window `ORDER BY` does not expose top-level projection aliases.

Do not force the physical-column fixed-width row format onto:

- scalar functions
- built-in scalar, aggregate, expression-like, and window functions
- TVFs
- procedures
- schemas
- tables
- aliases
- keywords

## Wildcard expansion

Star expansion is separate from CompletionItem display.

Tab-based expansion uses semantic RowSource members.

The wildcard resolver uses the same tokenizer-backed current-statement range as
QueryScope and completion. It never scans into an adjacent statement, while CTE,
derived, table-variable, temp-table, VALUES, TVF/APPLY, and set-result RowSources
retain their established expansion behavior. Source and column order remain
semantic order.

The native keybinding remains Tab-only. Enter has no expansion binding and ordinary
Enter edits never invoke the expansion command.

Decorative type headers and presentation strings must never enter expansion logic.

## Clause domains

The completion domain of a statement prefix is resolved from the governing clause
found by scanning the whole prefix at the cursor's own parenthesis depth, not from a
fixed token window. `GROUP BY`, `HAVING`, `ORDER BY`, `OPTION`, `OFFSET`, `FOR`, and
window clauses therefore keep their expression domain regardless of how much SQL
precedes the cursor. `FROM`, `JOIN`, `APPLY`, `USING`, and `MERGE` introduce
row-source positions. An unrecognized word is treated as an ordinary identifier so an
incomplete statement never flips domains by accident.

## Local variable completion

Typing `@` is a native CompletionItemProvider trigger alongside `.`. At `@` or a
partial token such as `@Man`, the provider replaces the complete variable token with
the declared name, so acceptance produces exactly one `@`. Variables use normal
case-insensitive contiguous Contains filtering, deterministic ordering, canonical
type metadata, and the native Variable CompletionItem kind. They participate only
in legal expression domains; scalar variables never enter FROM/DML-target domains.

## Regression invariants

The following cases should remain protected:

### No ExpectedType

    SELECT s.
    FROM T AS s;

Equivalent physical columns remain alphabetically ordered.

### ExpectedType

    WHERE a.BigintColumn = b.

Compatible members may group/rank higher.

Incompatible members remain available.

### Contains

    b.address

filters before grouping.

### Physical metadata

A column marked UQ/FK/PK in ordinary completion keeps that role when ranked or
grouped.

### Long names

The visible name is bounded.

The inserted name remains complete.
