# Testing Strategy

## Purpose

Query Puppy for T-SQL has several distinct verification layers.

Use the lowest layer that proves the behavior, but completion integration bugs
usually require provider-level or Extension Host verification.

Do not claim a behavior is verified merely because a helper unit test passes.

The contracts under test are described in [Architecture](ARCHITECTURE.md), the
[Completion Pipeline](COMPLETION_PIPELINE.md), and the
[SQL Type System](TYPE_SYSTEM.md).

## Test layers

### Unit tests

Use for isolated logic such as:

- Contains matching
- SQL type normalization
- compatibility classification
- datatype formatting
- role formatting
- projection parsing
- scope helpers
- relationship indexing
- relationship provenance/confidence discrimination
- declared-FK physical-detail retention
- sort-key construction
- documentation helpers

Unit tests should be fast and deterministic.

Connection-boundary tests also verify backend-neutral active context resolution,
database enumeration, metadata query execution, fake-backend compatibility,
session API reuse, concurrent active-context coalescing, transient
shared-connection reuse within one metadata operation, consent-session
acquisition and fail-closed behavior without a granted session, failure/retry
behavior, and dynamic connection/database switching. A deterministic source
audit rejects mssql-only symbols outside `src/mssql`, imports from the mssql
layer outside the composition root, and mssql-specific terminology in neutral
backend, command, completion, metadata, and parser modules. Separate fake
context-resolver and metadata-backend implementations prove that completion
scope discovery does not assume both capabilities have the same object identity.
The source audit also
rejects intersection dependencies that recombine the two neutral interfaces inside
production consumers, including class or interface inheritance that requires both.
The fake active context contains only the opaque connection identity and database
used by current production routing and cache behavior.

A focused source contract also protects the semantic layering boundary: Relationship
Intelligence consumes the neutral `SemanticCatalog` database/index context and must
not import Completion-layer context types. Completion may extend and adapt that
context, but Relationship tests and future semantic consumers must not need a fake
`CompletionScope`.

### Persistent metadata lifecycle tests

Protect the cache lifecycle with deterministic stores and an injectable clock:

- canonical metadata survives serialization/deserialization and rebuilds equivalent
  object, callable, key, writable-column, and relationship indexes
- concurrent cold consumers issue one loader call and one persistent write
- warm hydration returns the persisted snapshot before its SQL refresh resolves
- the first cached use in each session schedules only one refresh
- stale metadata remains available until a complete replacement has been persisted
  and atomically swapped
- refresh failure retains memory and disk snapshots and uses a bounded retry point
- 14 minutes 59 seconds is not stale; 15 minutes becomes eligible on the next use
- manual and automatic refreshes use and coalesce through the same cache path
- server/database identities remain isolated and secondary databases remain lazy
- corrupt or format-incompatible cache files fall back to a cold load
- serialized snapshots exclude secrets, static built-ins, CompletionItems, and
  document-local state
- the memory index remains the hot path with no repeated SQL load or disk
  deserialization

Do not sleep for the refresh interval in tests and do not provision SQL fixtures
from runtime or test extension code.

### CompletionProvider tests

Use the actual CompletionItemProvider for user-facing completion behavior.

This is the preferred regression layer for:

- candidate presence
- candidate absence
- candidate ordering
- Contains behavior
- explicit qualifier behavior
- type grouping
- physical-column metadata
- filterText
- insertText
- sortText
- group headers
- UPDATE/INSERT context
- scope resolution integration

If a bug only occurs after several semantic layers combine, a helper-only test is
not enough.

### Extension Host tests

Use Extension Host tests for behavior involving real VS Code extension
registration/API integration.

Examples:

- provider registration
- command registration
- Signature Help registration
- trigger behavior
- extension activation
- settings interaction

The 0.12 runtime-parity sentinel exercises the registered completion provider,
compares its built-in inventory with the authoritative static catalog, retains an
explicit Contains assertion, and covers representative datepart, window, and
Signature Help paths. This protects against source/catalog expansion failing to
reach the activated extension bundle.

### Public CI

GitHub Actions runs two jobs on Node.js 24 LTS for pushes and pull requests. The
deterministic quality job installs the committed lockfile with `npm ci`, then runs
formatting, ESLint, strict TypeScript, and the complete `npm test` unit/provider
suite. The full suite already executes every `contract:` sentinel, so CI does not
repeat the contract-only subset as a second test run.

The separate Extension Host and production-build job runs the canonical `npm run
verify` flow under `xvfb-run`. Keeping Electron-backed native provider registration
coverage separate preserves clear failure ownership without weakening the fast
quality gate. Release verification still reruns the canonical flow from the exact
release source before packaging.

The default workflow deliberately omits live SQL integration tests because they
need separately provisioned fixtures and credentials.

### Live SQL integration tests

Use the existing SQL Server fixtures for catalog behavior that should be verified
against real SQL Server metadata.

Examples:

- PK/UQ/FK discovery
- filtered unique indexes
- INCLUDE behavior
- composite keys
- composite FKs
- disabled/untrusted FK state
- referential actions
- same-name objects in different schemas
- database isolation
- scalar function signatures

Runtime extension code must not provision these fixtures.

### Installed VSCodium acceptance

Use installed packaged VSIX testing for native widget behavior that automated object
assertions cannot prove completely.

Examples:

- actual Suggest Widget layout
- text clipping
- group-header readability
- Signature Help UX
- Tab wildcard expansion
- full identifier insertion after truncated presentation
- mid-word Contains visibility while typing (the native word-start filter must stay
  disabled for SQL)

Do not declare a visual problem solved from TypeScript object inspection alone.

## Permanent feature-contract suite

Run the compact cross-feature regression gate with:

```bash
npm run test:contracts
```

Contract sentinels have test names beginning with `contract:`. The command loads the
normal test files but executes only those sentinels, so it protects high-risk
cross-feature behavior without duplicating production implementations or replacing
the complete `npm test` run.

When a production regression is found, first add or identify a `contract:` test that
fails for the reported SQL shape. A newly added test that fails because its expected
value was written incorrectly is a test-authoring error, not evidence of a product
regression; correct the assertion and record that distinction rather than changing
production code to satisfy it.

### Feature contract inventory

This table is the maintained feature-to-sentinel map. `Implemented` means the
behavior is part of the current product contract. Deferred and obsolete entries are
listed explicitly so historical milestone notes are not mistaken for current
promises.

| Feature area                                                                         | Status                           | Sentinel test or fixture                                                                                      |
| ------------------------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Case-insensitive contiguous Contains matching                                        | Implemented                      | `matcher-sorter.test.ts` — `contract: Contains matching is contiguous and case-insensitive`                   |
| SQL scope disables the native word-start filter                                      | Implemented                      | `feature-contracts.test.ts` — `contract: SQL completion disables the native word-start filter`                |
| Exact object ranking without prefix-family suppression                               | Implemented                      | `candidates.test.ts` — `contract: exact RowSource matches retain longer prefix-family Contains candidates`    |
| Database discovery, lazy cross-database loading, and unqualified isolation           | Implemented                      | `completion-scope.test.ts` database-discovery and secondary-metadata contracts                                |
| Same-server database/schema/object qualification                                     | Implemented                      | `candidates.test.ts` — three-part completion contract                                                         |
| Tables, views, synonyms, and TVFs as RowSources                                      | Implemented                      | `candidates.test.ts` — row-source type contract                                                               |
| Explicit qualifier members remain source-local                                       | Implemented                      | `feature-contracts.test.ts` comparison, callable, and UPDATE RHS contracts                                    |
| SELECT/WHERE/GROUP/HAVING/ORDER and incomplete clause recognition                    | Implemented                      | `clause-context.test.ts` — incomplete clause contract                                                         |
| JOIN positional visibility                                                           | Implemented                      | `clause-context.test.ts` — positional RowSource contract                                                      |
| Projection alias clause visibility                                                   | Implemented                      | `clause-context.test.ts` — projection alias contract                                                          |
| Nested, correlated, shadowed, and sibling QueryScopes                                | Implemented                      | `query-scopes.test.ts` nested and isolation contracts                                                         |
| UNION/UNION ALL/INTERSECT/EXCEPT projection semantics                                | Implemented                      | `query-scopes.test.ts` — set-operator contract                                                                |
| CTEs and chained CTEs                                                                | Implemented                      | `document-semantics.test.ts` — chained CTE contract                                                           |
| Temp tables, global temp tables, and table variables                                 | Implemented                      | `document-semantics.test.ts` — local declared-source contract                                                 |
| Batch-scoped typed scalar-variable completion and native `@` trigger                 | Implemented                      | `variables.test.ts` and activated Extension Host contracts                                                    |
| SELECT INTO inference                                                                | Implemented                      | `document-semantics.test.ts` — SELECT INTO contract                                                           |
| Derived tables                                                                       | Implemented                      | `document-semantics.test.ts` — derived projection contract                                                    |
| VALUES and APPLY RowSources                                                          | Implemented                      | `document-semantics.test.ts` — VALUES/APPLY contract                                                          |
| Smart Alias phase boundary, collisions, and cross-database names                     | Implemented                      | `feature-contracts.test.ts` and `productivity.test.ts` Smart Alias contracts                                  |
| Wildcard expansion qualification and Tab-only activation                             | Implemented                      | `productivity.test.ts` and `feature-contracts.test.ts` wildcard contracts                                     |
| PK/UQ/FK roles and canonical column metadata                                         | Implemented                      | `schema-intelligence.test.ts` role contract and `dml-call.test.ts` canonical-metadata contract                |
| Composite, directional, cross-schema, and disabled FK state                          | Implemented                      | `schema-intelligence.test.ts` relationship contract                                                           |
| Provenance-aware canonical relationship model and single graph                       | Implemented, internal foundation | `relationship-model.test.ts` model, direction, determinism, and non-FK isolation contracts                    |
| Workspace ProjectDefined relationships, validation, isolation, and JOIN use          | Implemented                      | `project-relationships.test.ts`, `feature-contracts.test.ts`, and activated Extension Host contracts          |
| Explicit resolved-JOIN save as UserConfirmed, persistence, and reuse                 | Implemented                      | `resolved-join-relationship.test.ts`, `project-relationships.test.ts`, and activated Extension Host contracts |
| Learned JOIN evidence acquisition and candidate policy                               | Implemented                      | `learned-relationship-candidates.test.ts` and activated Extension Host contracts                              |
| Conservative pair-bounded heuristic JOIN predicate candidates                        | Implemented                      | `heuristic-relationship-candidates.test.ts`, source contracts, and activated Extension Host contracts         |
| Same-named objects across schemas/databases                                          | Implemented                      | `candidates.test.ts`, `schema-intelligence.test.ts`, and activated Extension Host contracts                   |
| FK-aware JOIN predicates, used-mapping suppression, and composite FKs                | Implemented                      | `join-intelligence.test.ts` and activated Extension Host contracts                                            |
| Relationship ranking after Contains                                                  | Implemented                      | `join-intelligence.test.ts` — relationship ranking contract                                                   |
| No inferred cross-database FK relationships                                          | Implemented                      | `join-intelligence.test.ts` — cross-database negative contract                                                |
| INSERT writable-column semantics                                                     | Implemented                      | `dml-call.test.ts` — INSERT target contract                                                                   |
| UPDATE target/RHS ownership and nested expression depth                              | Implemented                      | `dml-call.test.ts` and `type-intelligence.test.ts` UPDATE contracts                                           |
| DELETE, OUTPUT inserted/deleted, and EXEC parameters                                 | Implemented                      | `dml-call.test.ts` DELETE, OUTPUT, and EXEC contracts                                                         |
| Catalog scalar functions and TVF call signatures                                     | Implemented                      | `dml-call.test.ts` — catalog signature contract                                                               |
| Built-in completion, signatures, ExpectedType, and return inference                  | Implemented                      | `builtin-functions.test.ts` and `broader-language-intelligence.test.ts` contracts                             |
| Aggregates, windows/OVER, CASE/COALESCE, and datepart grammar values                 | Implemented                      | `broader-language-intelligence.test.ts` provider and inference contracts                                      |
| Type normalization, ExpectedType, compatibility ranking, and visibility              | Implemented                      | `type-intelligence.test.ts` ExpectedType and ranking contracts                                                |
| Canonical physical-column layout and long-name semantic preservation                 | Implemented                      | `presentation.test.ts` physical-column presentation contracts                                                 |
| Native function and stored-procedure Signature Help                                  | Implemented                      | `provider-registration.test.ts`, `dml-call.test.ts`, and activated Extension Host contracts                   |
| Document-local Go to Definition / Peek Definition and local-variable Hover           | Implemented                      | semantic/presentation tests, source contracts, and activated Extension Host provider commands                 |
| Catalog-backed physical column/object Hover                                          | Implemented                      | `semantic-hover.test.ts`, source contracts, and activated Extension Host Hover commands                       |
| Native lossless SQL formatting (document and exact-unit range)                       | Implemented                      | `sql-formatting.test.ts`, source contracts, and activated Extension Host formatting commands                  |
| Qualified/unqualified physical source binding, custom-schema qualification, ordering | Implemented                      | `local-source-binding.test.ts` plus the binding and ordering contracts in `candidates.test.ts`                |
| Clause-domain resolution, comma sources, and MERGE scoping                           | Implemented                      | `context.test.ts` clause/`MERGE` contracts plus the candidate and `QP1003` contracts                          |
| Document-local semantic Rename                                                       | Implemented                      | `semantic-rename.test.ts`, source contracts, and activated Extension Host rename commands                     |
| Native Quick Fixes for document-local diagnostics (QP1003)                           | Implemented                      | `semantic-quick-fix.test.ts`, source contracts, and activated Extension Host code actions                     |
| Document-local Find References                                                       | Implemented                      | semantic, source-contract, and direct/activated Extension Host tests                                          |
| Document-local Document Highlights                                                   | Implemented                      | semantic, source-contract, and direct/activated Extension Host tests                                          |
| Document-local Document Symbols / Outline                                            | Implemented                      | whole-document semantic, initializer-preview, source-contract, and direct/activated Extension Host tests      |
| High-confidence document-local semantic diagnostics                                  | Implemented                      | `document-semantic-diagnostics.test.ts`, source contract, and activated Extension Host QP1001/QP1002 tests    |
| Backend-neutral connection and metadata boundary                                     | Implemented                      | `backend-boundary.test.ts` fake-backend contracts                                                             |
| Shared mssql connection context without extension-owned credentials                  | Implemented                      | `connection.test.ts` mssql adapter contracts                                                                  |
| Read-only Schema Intelligence initialization                                         | Implemented                      | `metadata-loader.test.ts` — catalog-read-only contract                                                        |
| Document semantic version cache                                                      | Implemented                      | `document-semantic-cache.test.ts` — invalidation contract                                                     |
| Document-local semantic symbol/reference foundation                                  | Implemented, internal foundation | `document-semantic-symbols.test.ts` — identity, range, scope, shadowing, and isolation contracts              |
| Concurrent in-memory catalog load coalescing                                         | Implemented                      | `metadata-cache.test.ts` — catalog coalescing contract                                                        |
| Persistent hydration, stale-while-revalidate, isolation, allow-listing, and recovery | Implemented                      | all `contract:` tests in `persistent-metadata.test.ts`                                                        |
| Microsoft suggestion and Quick Info coexistence                                      | Implemented                      | focused scoped configuration tests plus activated Extension Host setting contracts                            |
| Real SQL Server catalog/relationship metadata                                        | Implemented, opt-in verification | `tests/integration/intellisense-lab.test.ts` and separately provisioned SQL fixtures                          |
| Native Suggest Widget layout and installed-editor interaction                        | Implemented, manual verification | `tests/extension/index.ts` plus installed-editor acceptance                                                   |
| Linked Servers and arbitrary four-part cross-server intelligence                     | Deferred                         | No sentinel; outside the same-server database contract                                                        |
| Full SQL grammar/type-precedence coverage and every SQL Server built-in              | Deferred                         | No sentinel; current parsers and built-in catalog are deliberately bounded                                    |
| Runtime fixture provisioning or extension-owned SQL credentials                      | Prohibited                       | Read-only loader and shared-connection contracts are negative sentinels                                       |
| Pre-persistent memory-only catalog lifecycle                                         | Obsolete                         | Replaced by persistent metadata lifecycle contracts                                                           |
| StartsWith/fuzzy/prefix-bonus ranking                                                | Obsolete and prohibited          | Contains contract is the authoritative negative sentinel                                                      |

The four installed-editor regression shapes involving `qpacc.Customers`,
`qpacc.OrderLines`, `qpacc.CompletionLayoutStress`, and
`qpacc.CalculateBillingTotal_Manual` are represented directly in
`feature-contracts.test.ts`. They deliberately construct canonical metadata rather
than provisioning SQL. If those tests pass but an installed catalog contains no
`qpacc` objects, the failure is a missing or stale integration prerequisite, not a
reason to broaden explicit-qualifier completion or guess unresolved aliases.

### Explicit qualifier membership invariant

For an explicit qualifier such as `c.`, tests must prove this order of operations:

1. resolve `c` against legally visible RowSources
2. enumerate only the canonical members owned by that source
3. infer an ExpectedType from the surrounding expression when reliable
4. rank and group those already-resolved members

ExpectedType must never replace the qualified member domain, broaden it to unrelated
sources, or hide incompatible but legal members. If the RowSource itself cannot be
resolved because its catalog or local metadata is absent, the provider must not
invent members.

### Incomplete SQL acceptance invariant

Incomplete editor-state SQL is a first-class test input. Contract and provider tests
must cover open expressions such as `DATEADD(day, 1, c.`, `fn(c.`,
`SET Column = c.`, and `JOIN ... ON left.Column = right.` without requiring closing
parentheses, semicolons, or a complete statement after the cursor.

## Bug-fix workflow

For a practical bug:

1. reproduce the issue
2. identify the failing subsystem/path
3. add a regression test if practical
4. verify the new test fails against the broken implementation
5. fix the root cause
6. run the regression
7. run nearby regression suites
8. inspect the final diff
9. perform installed acceptance when native UI behavior matters

Do not modify an expected test value merely to fit incorrect implementation
behavior.

## Manual SQL acceptance tests

When user-visible IntelliSense behavior needs manual checking, provide a compact
copy/paste SQL suite. A combined file is acceptable only when its isolation
boundaries are unmistakable.

For database-backed acceptance, state the required active database prominently.
The active database selected by the mssql editor connection is authoritative; a
`USE` statement inside intentionally incomplete SQL is not a substitute. If a
fixture script finishes in another database, explicitly switch the editor back to
the required database and run **Query Puppy for T-SQL: Refresh Schema Metadata**
when provisioning or database changes may have left cached metadata stale.

Every intentionally incomplete SQL scenario must say **RUN ALONE IN A FRESH SQL
EDITOR**, identify the exact cursor position, and distinguish positioning the
cursor from typing a trigger character. Use the native editor commands precisely:

- `Ctrl+Space` opens ordinary completion.
- `Ctrl+Shift+Space` opens Signature Help / Parameter Hints manually.
- Typing `(` tests automatic Signature Help activation.

Comments inside the SQL document may contain:

- test number
- feature/context name
- cursor position

Do not put expected candidate column names into SQL comments.

VS Code/VSCodium word-based completion may expose comment text as generic `abc`
suggestions and create false positives.

Bad:

    /* Expected:
       CustomerId
       ExternalKey
    */

Good:

    /* TEST 03
       Cursor hinter c.
    */

Expected semantic results are documented separately outside the SQL script.

## Manual candidate expectations

Only semantic Query Puppy for T-SQL items count as successful results.

Generic editor word suggestions with an `abc` icon do not count.

When equivalent expected candidates form a list, document them alphabetically.

When type-aware grouping intentionally changes ordering, document:

1. group heading
2. candidates alphabetically inside that group

## Contains tests

Always protect the matching contract:

- case-insensitive
- contiguous Contains
- no fuzzy behavior
- no StartsWith-only behavior

Semantic Contains alone does not prove the editor shows the result. The native
Suggest Widget applies its own word-start rule unless the SQL language scope
disables it, so `filterText` and the contributed
`editor.suggest.matchOnWordStartOnly: false` default are part of the contract. A
mid-word fragment such as `ustomer` for `CustomerId` must remain a visible native
suggestion. Provider-level or unit tests cannot observe that native filtering step;
installed-editor acceptance covers it.

Example fragment:

    address

may match:

    BillingAddressId
    PrimaryAddressId
    ShippingAddressId

An exact object name that is also a prefix of longer object names must affect only
ranking. The exact object and every longer legal Contains match remain independent
completion candidates with complete replacement ranges and canonical RowSource
identity.

## Smart Alias boundary tests

Protect the semantic phase boundary between RowSource-name completion and Smart
Alias Suggestions:

- an identifier touching the cursor remains object-name completion
- separating whitespace after a resolved RowSource enables alias completion
- separating whitespace after `AS` enables the same preferred alias
- a completed RowSource inserts `AS <alias>`, while explicit `AS` inserts only the
  alias
- an unaliased predicate-bearing JOIN phase contains Smart Alias first and `ON`
  second; explicit `AS` contains only the alias
- an already supplied alias does not receive a redundant alias suggestion
- replacement ranges at alias positions are empty and never replace the RowSource
- deterministic collision fallback considers only legally visible QueryScopes
- automatic whitespace triggering waits for the post-edit cursor and occurs only
  when the provider resolves a semantic Smart Alias candidate
- the registered provider invocation caused by automatic Suggest uses the
  post-edit document version and contains the alias rather than the stale table
  domain
- first legal whitespace after a FROM/JOIN/APPLY RowSource or after `AS` is enough
  to trigger Smart Alias; a second space must not be required
- native CompletionItem presentation retains `AS <alias>` (or the alias alone
  after explicit `AS`) consistently as `label`, `insertText`, and `filterText`,
  identifies the short source name with
  `label.description`, retains schema-qualified source detail, and uses the stable
  local-binding kind

Prefix-family fixtures must prove that an exact shorter object never suppresses
longer Contains candidates while its identifier token is still active.

## No-ExpectedType regression

A query with no reliable ExpectedType must preserve the previous semantic ordering.

Protect at least one complete exact-order provider test.

This prevents candidate-own datatype from accidentally influencing ordering when no
type context exists.

## Type-aware tests

Verify:

- Exact/SameBase types rank strongly
- compatible family follows
- incompatible visible candidates remain present
- group headers appear only when useful
- equivalent items inside a group remain alphabetical

## Physical-column equivalence invariant

The same physical column obtained through:

- ordinary member completion
- grouped type-aware completion
- writable INSERT/UPDATE target completion, when eligible
- legal `inserted`/`deleted` OUTPUT member completion

must produce equivalent:

- role metadata
- datatype
- nullability
- filterText
- insertion behavior within the same qualification shape
- documentation
- visible physical-row presentation

Ignore deliberate ranking/group positioning differences. Syntax-aware qualification
may change `insertText` and replacement range between unqualified and already
qualified input, but accepting either must produce the same correctly qualified
column reference without changing canonical physical metadata.

Writable-target tests must separately prove that identity, computed, generated,
hidden, and rowversion columns remain excluded. OUTPUT pseudo-source tests must prove
that those columns retain canonical metadata when legally visible rather than being
subjected to writable-target filtering.

This test protects against duplicate CompletionItem pipelines.

## Long identifier tests

For identifiers longer than:

    NAME_WIDTH = 32

verify:

- visible label is bounded
- visible representation may use ellipsis
- filterText is complete
- insertText is complete
- Contains uses the complete identifier
- semantic sorting uses the complete identifier
- documentation contains the complete identifier
- accepting the item inserts the complete identifier

## QueryScope tests

Protect:

- local aliases
- implicit and explicit top-level statement isolation
- FROM RowSource-domain classification after a previous ORDER BY
- outer correlation
- multi-level correlation
- sibling isolation
- alias shadowing
- ordinary derived-table non-correlation
- APPLY correlation
- incomplete SQL
- SELECT/INSERT/UPDATE/DELETE/EXEC statement transitions without semicolons
- INSERT ... SELECT, CTE consumer, nested SELECT, and set-operation ownership
- standalone `GO` batch reset without treating `[go]` or `"go"` as separators

Do not test only parser output; provider-level scope behavior should also be
covered.

For column insertion, protect explicit-alias qualification in unqualified
expressions, bare insertion for unaliased sources and projection aliases, no duplicate
qualification after `alias.`/`alias.fragment`, distinct insertion for same-name
columns from different RowSources, correlated alias ownership, derived/CTE aliases,
and syntax-restricted DML targets.

## Document-local symbol/reference tests

Protect editor-neutral semantic identity and exact token ranges for:

- CTE declarations, consuming references, and chained CTEs
- written RowSource aliases and qualified occurrences
- nested alias shadowing, legal outer correlation, and sibling isolation
- scalar local variables and standalone `GO` batch boundaries
- table-variable declarations, RowSource uses, and distinct aliases
- deterministic temporary-table declaration/use binding
- unresolved and ambiguous occurrences remaining unbound

These tests must assert declaration-derived identity rather than matching identifier
text. They must not introduce VS Code provider types, catalog I/O, a navigation-only
parser, or a second scope resolver. Projection-alias navigation remains deferred until
its declaration/reference identity is reliable.

## Set operation tests

Protect:

- UNION
- UNION ALL
- INTERSECT
- EXCEPT
- first/leftmost result names
- branch sibling isolation
- legal outer correlation
- semantic star projection
- explicit CTE column-list overrides

## DML tests

Protect:

- INSERT writable columns
- INSERT VALUES expected type
- INSERT SELECT expected type
- UPDATE SET LHS
- UPDATE RHS
- multiple UPDATE assignments
- nested commas in UPDATE expressions
- DELETE scope
- OUTPUT
- inserted/deleted
- EXEC parameters

## Signature Help tests

Protect:

- automatic trigger after `(`
- active parameter
- comma advancement
- nested argument commas
- scalar UDF signatures
- TVF signatures
- manual Signature Help fallback
- unqualified and qualified catalog functions through the registered provider
- valid `EXEC`/`EXECUTE` procedure syntax without function parentheses
- positional and named procedure active parameters
- procedure parameter order, SQL types, and `OUTPUT`
- context-aware automatic procedure help at the first argument position

## Callable infrastructure invariant

Signature Help, function-argument ExpectedType, and scalar-call return inference
must resolve through the same parsed call-site and callable-signature
infrastructure.

Protect:

- qualification/name parts
- depth-aware argument ranges
- one active-argument calculation
- incomplete calls while typing
- catalog scalar UDF parameters and return type
- catalog TVF parameters and non-scalar semantics
- static built-in lookup, availability, optionality, and callable kind
- built-in completion without RowSource pollution or database I/O
- built-in family ExpectedType and fixed/derived/datatype-dependent returns
- aggregate callable kinds and SQL Server numeric return promotions
- CASE/COALESCE shared precedence, ISNULL distinction, and unresolved-input fallback
- required/optional OVER metadata plus window grammar and scoped member completion
- datepart grammar candidates only in the documented active argument
- built-in Signature Help for every supported definition, including nesting
- qualified physical members inside incomplete built-in and catalog callable
  arguments, including a `FROM` clause after the cursor
- same-server database-qualified resolution
- live supplemental-fixture metadata saved and reloaded through the production
  persistent snapshot format before catalog-UDF member completion

Helper coverage for the call site is necessary, but provider or Extension Host
coverage must also prove that native Signature Help consumes the common result.

## JOIN tests

Protect:

- actual FK-based predicate
- reverse query order
- current-right alias first
- multiple FKs between same tables
- composite FK predicate
- second and later predicates after `AND`/`OR`
- suppression of completed direct and reversed manual mappings
- partial-current-predicate replacement without premature suppression
- missing-only composite mappings and fully exhausted relationship suppression
- cross-schema FK
- disabled FK exclusion
- unrelated table negative case
- empty `ON` without an FK still returns legal semantic aliases and columns
  without a fabricated predicate
- automatic whitespace triggering after `ON` invokes native Suggest only after the
  provider resolves Query Puppy semantic candidates
- automatic whitespace triggering after ON-clause `AND`/`OR` invokes native Suggest
  only when an unused relationship predicate remains
- completed predicate-bearing JOIN sources offer `ON`; CROSS JOIN and APPLY do not
- completed unaliased JOIN sources expose exactly Smart Alias then `ON`; explicit
  `AS` exposes only the alias; completed aliases expose only `ON`
- accepting `ON` without an alias preserves declared-FK predicate completion
- the actual registered-provider domain after automatic ON triggering matches the
  manual domain at the same version and position
- positional visibility
- relationship-aware table ranking
- relationship-mapped member tie-breaking in both comparison directions
- no comparison-member reordering without a real relationship
- declared FKs map to authoritative provenance while retaining physical details
- one canonical relationship instance is used for incoming and outgoing traversal
- synthetic future provenances cannot fabricate FK details or enter production JOIN
  suggestions

Never treat same-name/type heuristic matches as proof of an FK relationship. A
provenance-tagged logical relationship is still not a physical FK and must never be
tested or presented as one.

## Project relationship tests

Protect the workspace relationship boundary with tests for:

- strict format version and JSON shape
- project-key isolation, cached reads, and explicit invalidation
- database/schema/object/column resolution
- non-empty ordered composite mappings
- missing endpoints/columns, duplicate mappings, and incompatible known types
- exact project deduplication and authoritative FK precedence
- incoming/outgoing/reverse traversal through the one canonical graph
- single and composite predicates in both query orders
- explicit provenance presentation without FK constraint/action claims
- physical snapshot exclusion and reapplication after hydrate/refresh
- no relationship suggestion without an explicit definition
- activated Extension Host behavior for project JOINs and declared-FK priority

Protect the explicit UserConfirmed workflow with:

- reusable resolved-JOIN candidates for single, composite, reversed, reordered,
  quoted, aliased, and meaningful self-join predicates
- action absence for arithmetic, functions, `OR`, inequalities, literals, variables,
  unresolved aliases/columns, repeated mappings, three-source predicates, transient
  RowSources, unrelated ranges, cross-database endpoints, and exact existing edges
- version-1 creation/appending, absent-provenance backward compatibility, invalid-file
  refusal, deterministic mapping persistence, and no fabricated FK details
- explicit persistent/project order: declared FK, UserConfirmed, ProjectDefined,
  LearnedFromQuery; heuristic provenance cannot be persisted or loaded by this boundary
- activated native Code Action registration, file creation in a disposable workspace,
  cache invalidation/reload, subsequent JOIN reuse, unsafe-predicate absence,
  declared-FK duplicate suppression, and untitled-document refusal

The Extension Host runner uses a fresh temporary workspace and user-data directory for
each run. It must remove that directory after both success and failure; tests must not
write acceptance relationships into the repository.

## Learned relationship evidence and candidate tests

Phase E1 evidence tests protect local acquisition and privacy. Phase E2 candidate tests
protect the explicit boundary from repeated evidence into lower-trust canonical runtime
relationships without turning those relationships into project or physical truth.

Editor-neutral tests cover:

- reuse of the existing resolved-JOIN candidate for aliases, operand reversal,
  reordered composite terms, casing, quoting, and meaningful self joins
- one deterministic composite evidence definition rather than separate column edges
- absence for arithmetic, functions, `OR`, inequalities, literals, variables,
  unresolved members, three-source predicates, transient sources, cross-database
  edges, meaningless self identity, and passive direction ambiguity
- persisted occurrence identity across repeated saves, document close/reopen, and
  recreated store/extension lifetime
- no count increase for completion/provider calls, formatting, alias changes, reordered
  terms, quoting, unrelated offset movement, or repeated unchanged saves
- independent same-relationship ordinals and remove/save/re-add behavior
- exact declared-FK, ProjectDefined, and UserConfirmed exclusion/removal by canonical
  semantic identity
- format-version-1 count-preserving upgrade, format-version-2 validation, corruption
  refusal, deterministic serialization, workspace-key isolation, and atomic persistence
- concurrent duplicate suppression and preservation of distinct document occurrences
- the 4,096-unique-record bound with count-first/canonical-identity eviction
- the 16,384 seen-occurrence bound with oldest-insertion/canonical-tuple eviction
- absence of SQL text, literals, credentials, connection strings, source locations,
  and filenames from the serialized format
- exact threshold behavior at observation counts 0, 1, 2, 3, and 8
- LearnedFromQuery/StrongEvidence construction only after current metadata validation
- stale objects/columns, incompatible types, cross-database edges, meaningless self
  identity, and malformed counts failing closed without UI pollution
- exact stronger-edge suppression while distinct mappings between the same objects
  remain independent
- one canonical graph for single, composite, reverse, and meaningful self traversal
- explicit trust order: declared FK, UserConfirmed, ProjectDefined, LearnedFromQuery
- learned JOIN predicate, comparison, and related-RowSource consumers plus deterministic
  presentation at observation counts 3 and 8
- cached candidate-overlay reuse and invalidation after evidence, project, metadata, or
  clear changes

Activated Extension Host coverage must use the disposable multi-root/user-data
infrastructure and prove that a real document save writes one local record, a second
actual occurrence increments it, completion calls and unrelated edits do not, and an
unchanged close/reopen remains deduplicated. It must prove that clear resets both
evidence and occurrences, counts below three yield no JOIN candidate, counts 3 and 8
show the learned detail/documentation, and disabled acquisition keeps qualifying
existing candidates visible. Workspace roots and no-workspace documents remain
isolated. Accepting the CompletionItem must leave `.query-puppy/relationships.json`
untouched. Explicitly saving the same resolved mapping through the existing
UserConfirmed workflow must suppress the learned duplicate while the confirmed
relationship enters ordinary completion. A declared-FK observation must create no
evidence.

The learning setting/clear command and source-boundary sentinel live in
`feature-contracts.test.ts`. The threshold is product-owned and must not become a
setting. Candidate resolution must not add a per-keystroke disk parse, catalog load, or
parallel relationship graph.

## Heuristic relationship candidate tests

Phase E3 tests protect precision before recall. The pure policy receives exactly two
already-resolved physical tables and must return zero or one transient
HeuristicCandidate/Candidate. Focused tests cover:

- exact `CustomerId -> Customers.Id` target-aware naming and the deliberately narrow
  single trailing-`s` form
- complete single-column PK and unfiltered UQ targets
- complete composite targets with same-name tenant/context components only beside a
  target-aware mapping
- deterministic structured evidence and explicit trust rank below LearnedFromQuery
- same-name-only, same-type-only, identical-PK, identical composite-PK, classic
  `Preislisten`/`PreislistenArtikel`, incomplete composite, incompatible/unknown type,
  missing key/column, filtered uniqueness, self-pair, ambiguous target-key, ambiguous
  source-assignment, and bidirectional ambiguity rejection
- whole-pair suppression by declared FK, UserConfirmed, ProjectDefined, or
  LearnedFromQuery truth
- canonical predicate rendering and native **Heuristic relationship JOIN** detail and
  documentation without fabricated FK metadata
- completion acceptance causing no project/evidence persistence and explicit save-JOIN
  promotion producing UserConfirmed truth
- unchanged FROM/JOIN object discovery and related-table ranking
- a source contract proving the policy does not scan `DatabaseIndex.objects`, load
  metadata, access storage, or enter learned/project persistence

Activated Extension Host coverage uses controlled physical table/key metadata with no
stronger relationship. It proves one composite heuristic predicate, Candidate evidence
presentation, identical-key false-positive rejection, stronger relationship
suppression, insertion-only acceptance, and promotion through the existing native
save-JOIN action in a disposable workspace. The promoted UserConfirmed relationship
must replace the fallback while learned evidence remains unchanged.

## DML target tests

Protect target-object completion for:

- `UPDATE |`
- `INSERT INTO |`
- `DELETE FROM |`
- Ctrl+Space at each empty target position contains target row sources and no
  scalar built-ins
- blank target whitespace does not schedule Query Puppy's forced multi-provider
  Suggest command
- schema-qualified and database-qualified target names
- Contains prefix families where an exact shorter target does not suppress longer
  legal matches
- separation between target-object completion and UPDATE assignment RHS
  expression completion

Existing DML column, OUTPUT, DELETE alias, and EXEC parameter tests remain the
guards for the non-target DML phases.

## Schema Intelligence tests

Protect:

- PK
- UQ
- FK
- PK+FK
- UQ+FK
- filtered unique indexes
- INCLUDE safety
- composite key ordering
- composite FK ordering
- incoming/principal direction
- duplicate object names across schemas
- database isolation

## Wildcard expansion tests

Protect the interaction contract:

    Tab expands
    Enter does not expand

Test:

    *
    alias.*
    single source
    aliased source
    multiple sources
    local RowSources
    sequential statement isolation

Activated Extension Host coverage must execute the registered expansion command
against both `*` and `alias.*`, and prove an ordinary Enter edit leaves the wildcard
unchanged.

## High-confidence diagnostic tests

Protect editor-neutral and activated native behavior for:

- `QP1001` cross-`GO` scalar/table-variable evidence, declaration-position
  availability, deterministic multiple-declaration behavior, and existing fail-closed
  cases without generic same-batch use-before-declaration linting
- `QP1002` only when a qualified reference has exactly one matching RowSource binding
  in its semantic statement, that binding is explicitly aliased, and it is outside
  the canonical QueryScope visibility chain
- `QP1003` on each additional case-insensitive explicit row-source alias declaration
  in one canonical QueryScope, including AS/non-AS and supported physical/local,
  derived, CTE-source, VALUES, and APPLY forms
- exact issue code, Error severity, message, and qualifier-token range
- one issue per proven offending reference in deterministic source order
- inner-to-outer, sibling-subquery, and derived-table visibility violations
- valid outer correlation, shadowing, and APPLY left-side visibility remaining clean
- unknown and multipart physical qualifiers, unrelated statements/`GO` batches,
  ambiguous declarations, module bodies, and positional APPLY cases failing closed
- nested shadowing, sibling/CTE/set-branch isolation, implicit source-name collisions,
  projection aliases, variables, malformed/incomplete sources, and unsupported
  comma-separated source lists remaining outside `QP1003`
- native source `Query Puppy`, correction updates, and document-close cleanup

These tests must reuse the document semantic analyzer and QueryScope resolver without
catalog, backend, filesystem, workspace-search, or VS Code dependencies in the
editor-neutral collector.

### Diagnostics performance benchmark

Measure the synchronous editor-neutral diagnostics path with:

```bash
npm run benchmark:diagnostics
```

The benchmark calls the production `collectHighConfidenceDocumentIssues()` collector
for deterministic small, medium, and large tiers of ordinary statements, `GO`/local
variable batches, nested alias scopes, and a mixed script. It performs one unrecorded
warm-up per case, reports every measured run plus median/minimum/maximum durations,
and fails if the generated QP1001/QP1002/QP1003 counts change. Timings are comparative
developer evidence, not machine-independent pass/fail thresholds. The benchmark needs
no SQL Server, catalog, connection, project, or network context and is excluded from
the VSIX.

## Lossless formatting foundation tests

Protect the editor-neutral formatting core with deterministic tests for:

- exact source reconstruction and UTF-16 offsets across whitespace, comments,
  Unicode/escaped strings, delimited identifiers, variables, parameters, numbers,
  compound operators, punctuation, LF, and CRLF
- explicit scanner refusal for unterminated protected constructs and unsupported
  lexical characters
- complete `GO`, positive repeat counts, trailing comments, final separators, and
  final newlines remaining exact while protected or identifier uses of `GO` are not
  separators
- unsupported `GO` forms, SQLCMD/template regions, malformed nesting, incomplete SQL,
  semicolon-less adjacent statements, procedural/module batches, and MERGE failing
  closed
- conservative complete SELECT/CTE/JOIN/APPLY and common INSERT/UPDATE/DELETE/OUTPUT
  unit preparation, including explicit declined regions between supported neighbors
- exact top-level range selection and rejection of nested or partial selections,
  especially the derived-table SELECT regression that mssql formatted unsafely
- whitespace-only candidate acceptance plus rejection of token insertion, removal,
  reordering, merging, splitting, spelling/case changes, semicolon changes, comment
  movement, line-comment consumption, and unit-edge whitespace changes

The deterministic large-corpus test must reconstruct the complete source and retain
the expected unit count. Measure scanner/unit-preparation scaling separately with:

```bash
npm run benchmark:formatting
```

That benchmark performs one unrecorded warm-up, validates reconstruction and unit
counts on roughly 26 KB mixed and 300 KB SELECT corpora, and reports each run plus
median/minimum/maximum durations without machine-dependent thresholds. It measures
foundation preparation only, not formatter-engine or provider throughput, and needs no
SQL Server, catalog, connection, filesystem fixture, or network context.

## Lossless SQL formatting tests

Protect the formatting engine and native provider with tests for:

- exact non-whitespace token preservation across strings, delimited identifiers,
  comments, operators, and terminators
- top-level clause line breaking, tight calls, spaced `exists (`/`in (`/`values (`,
  and unary-operator spacing
- comment and protected-text preservation, including CRLF documents keeping CRLF
- configurable indentation width and rejection of unsupported widths
- declined procedural/module batches, `MERGE`, SQLCMD, template placeholders,
  unbalanced parentheses, incomplete statements, and semicolon-less neighbors
  keeping their exact bytes while supported neighbors are formatted
- exact-unit range formatting accepting one complete statement and refusing nested
  or partial selections
- idempotence: formatting already-formatted output is a no-op
- provider registration on both native formatting interfaces, manifest command and
  setting contribution, and activated Extension Host formatting plus declined-range
  behavior

## Document-local semantic rename tests

Protect Rename with tests for:

- every occurrence of one identity updating together, including declaration and all
  bound references
- shadowed nested aliases, sibling query scopes, and independent statements keeping
  their own names
- scalar local-variable renaming and per-kind name validation (`@name`, `#name`, plain
  identifiers)
- same-scope collision rejection and the no-op case for the current spelling
- fail-closed behavior for physical database objects, projection aliases, unresolved
  occurrences, and unsupported or unsafe names
- provider registration on the native Rename interface, `prepareRename` returning
  `null` for unsupported symbols, and activated Extension Host rename plus rejected
  physical-object behavior

## Document-local Quick Fix tests

Protect the `QP1003` Quick Fix with tests for:

- renaming only the additional duplicate declaration and the references it
  unambiguously shadows, leaving the first declaration intact
- refusing a fix when a same-name reference inside the declaring `JOIN ... ON`
  condition could resolve to either source
- never proposing a name that is already used as a qualifier or already declared in
  the scope
- failing closed for non-`QP1003` ranges, invalid ranges, and unrenameable positions
- the fix removing the diagnostic after it is applied
- native `QuickFix` registration next to the existing `RefactorRewrite` relationship
  action, and activated Extension Host code-action behavior

## Local variable tests

Protect:

- one and multiple scalar declarations, including no initializer
- declared SQL type/facets and native Variable presentation
- exact source previews for directly declared numeric, string, Unicode-string, and
  `NULL` literals, including deterministic truncation and multiline rejection
- compound expressions, calls, variable references, and subqueries failing closed
- declaration/reference reuse of canonical initializer metadata without assignment
  tracking
- exact combined-document initializer previews and individual registered Hover
  contributions at declaration and reference positions, including packaged-runtime
  activation
- one complete plain Query Puppy variable Hover without SQL code blocks or separate
  Query Puppy fragments, both directly and through native registration
- Microsoft Quick Info effective-scope resolution, explicit setting writes, one-time
  notice state, concise status, and no changes to suggestions or error checking
- independent native Hover-provider aggregation without attributing the controlled
  provider to the mssql Extension Host stub
- `@` registered trigger and partial Contains matching
- exact replacement without duplicated `@`
- same-batch visibility across semicolon and implicit statement boundaries
- nested/correlated query visibility
- standalone `GO` reset and non-separator `[go]`/`"go"` identifiers
- scalar/table-variable separation and scalar exclusion from FROM
- undeclared SET targets never becoming declarations

## Verification claims

Never report:

    tests passed

unless those tests actually ran.

If some layer cannot run, report:

- which layer was not run
- why it could not run
- what remains unverified

## Final development checks

Use the project's existing package scripts/tooling for:

- formatting
- lint
- strict TypeScript
- unit/regression tests
- provider tests
- Extension Host tests
- production build
- VSIX packaging
- credential/archive scan

Do not invent alternative commands if the repository already defines authoritative
ones.

For normal Codex tasks, run the non-production checks relevant to the change but do
not run a production build, bundle, VSIX package, or publication unless the user
explicitly delegates that step. Human developers retain the full build and package
workflow documented in [Development](DEVELOPMENT.md).

## Publishing

Packaging/installing locally is testing.

Publishing is not testing.

Never publish ad hoc as a test. Publication requires an explicit user request or an
established documented release workflow whose configured release condition owns the
publication step.
