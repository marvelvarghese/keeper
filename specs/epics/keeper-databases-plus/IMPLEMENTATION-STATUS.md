# keeper-databases-plus (KA) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KA1 — relations, rollups and formulas | KA-1 to KA-4 merged (stage and prod checks pending) | #140, #144, #146, #153 |
| KA2 — timeline, gallery and chart views | KA-5, KA-6 merged (stage checks pending) | #155, #156 |
| KA3 — forms | KA-7 merged (stage checks pending) | #157 |

## KA-1 — as built

- `packages/formula` (`@saas/formula`, component `formula`, no
  dependencies): `parse`, `check` (and `compile`, the two together),
  `evaluate`, `tokenize` for the editor's colouring and `CATALOG` for its
  function list. Every function of design §1.5 is in the allow-list with a
  test; lambdas, `let`/`lets`, `test`/`match`, `style`/`unstyle`/`link`/`id`
  and `prop(…).prop(…)` are `unsupported` parse errors that say why.
- Limits as designed: source 2,000 characters; 500 nodes and depth 32,
  counted while parsing so nothing recurses past them; 10,000 steps per row
  (list functions cost one step per item, `sort` n·log n); text 2,000
  characters; lists 1,000 items; `repeat` 100. A limit or fault gives empty
  with the code (`step_limit`, `text_too_long`, `list_too_long`,
  `div_zero`, `type_mismatch`, `invalid_argument`); `evaluate` never throws.
- `check` resolves `prop("Name")` to the property id in the typed AST and
  returns `resultType` (number, text, boolean, date, list; a person or page
  result is text), `volatile` (now(), today(), or a volatile property) and
  `dependsOn`.
- An independent review (PR #140) found no way out of the sandbox and one
  contract break: a malformed row value could make `evaluate` throw. Now
  every row value is checked at `prop()` (its shape, text ≤ 2,000, at most
  1,001 values in a cell, nested ones included), comparisons and list
  functions cost steps by the size of what they touch, a result is written
  as its stored type (a person or page as text), `round` rounds half away
  from zero in decimal, units are looked up in a Map, `toNumber` takes
  decimals only, and anything unforeseen is empty with an error, never a
  throw.
- The vitest suite (`profile: verify` on dev) has 300 cases; one reads the
  package's sources and fails on `eval(`, `Function(`, `RegExp`, `fetch`,
  dynamic `import()`, `globalThis` or an import from outside the package.

## KA-2 — as built

- Migration `390_pages_relations`: `kp_row_relations` (key `property_id,
  row_id, target_row_id`; index `org_id, target_row_id, property_id`),
  `kp_formula_deps`, and `computed`, `stale`, `error` on `kp_row_values`.
- `POST …/properties` with `type: "relation"` and `config: {
  targetDatabaseId, twoWay?, reverseName?, limit? }` answers `{ property,
  reverseProperty }`. Two-way needs edit on the target database (one-way,
  read) and writes both properties in one batch; the reverse is named after
  the source database unless `reverseName` says otherwise. A self-relation is
  one-way only. Rollup and formula are refused until KA-3.
- Links: `GET|PUT|POST /pages/{row}/relations/{prop}` (and a relation value
  in `PATCH …/values` or `POST …/rows`, a list of row ids meaning PUT) from
  either side. Every target must be a live row of the other database that the
  caller can read, or the request is 422 `relation_target_mismatch` with
  `details.ids`. A PUT replaces only the links the caller can read; links to
  rows they cannot read stay. `limit: "one"` holds one link; a row links to at
  most 1,000.
- Each side keeps a `kp_row_values` row per row whose value and `sort_num`
  are its number of links (none at zero), refreshed in the same batch as the
  link change by two set-based statements per side. "is empty" and a sort by
  count use KD's indexed path; `contains`, `does_not_contain` and
  `contains_any` are an `EXISTS` on `kp_row_relations` by its key (a test
  reads the query plan).
- The query shows a relation's value as the first 25 linked rows the caller
  can read, adds `relations[prop] = { total, hidden }` to the row and the
  titles in `related`; a trashed target is skipped (risk KA-I) and an
  unreadable one counted, never named.
- Deleting the forward property deletes its links and the reverse property;
  deleting the reverse leaves the forward one-way. Purging a row deletes its
  links both ways in the purge batch; trashing keeps them.
- An independent review (PR #144) found no leak or injection and six
  should-fixes, all fixed with tests: the limit and the cap now hold for
  links made from the reverse side; a replace keeps links to trashed rows;
  a purge lowers the surviving rows' counts on both sides before the links
  go (and an index on `org_id, row_id` serves it); deleting a two-way
  relation needs edit on the other database too (else 409); a new row whose
  links are refused is not made; links added from the reverse side get a
  real position after the source row's last.
- The edge forwards `/pages/{id}/relations/{prop}` (GET, PUT, POST);
  `client.databases.relations`, `replaceRelations`, `changeRelations` in the
  SDK. The app knows the three new types by name and icon and leaves them out
  of the "+" menu until KA-4.

## KA-3 — as built

- `POST …/properties` takes `rollup` (`{ relationPropertyId, targetPropertyId
  | "title", fn }`, one of the 21 functions of design §1.1, refused when it
  does not fit the target's type, and only over a database the caller can
  read) and `formula` (`{ source }`, 422 `formula_invalid` with `details.at`
  and `details.reason`). The server adds `resultType`, and for a formula
  `volatile` and `dependsOn`. `PATCH` of either re-checks it the same way.
  `POST /formulas/check { databaseId, source }` answers without saving.
- Saving writes `kp_formula_deps` (a rollup reads its relation on the same
  row, and its target through the relation) and refuses a cycle with 422
  naming it ("This would depend on itself: Total → F → Project total →
  Total"), followed across databases. It marks every row of the database
  stale; the next queries compute it.
- `apps/pages-worker/src/databases/compute.ts`: a value write computes the
  row's rollups and formulas in dependency order and the rows that read it
  (through `kp_formula_deps` and the relations, three hops), all in the
  write's batch, with an overlay of the values being written. A link change,
  a new row, a title change and a row trashed or restored compute right
  after their own write. Past 200 rows the rest are marked stale; every
  query first recomputes up to 500 stale rows (partial index, migration
  `410_pages_computed_stale`).
- Values are stored with their typed copies (number and boolean on
  `sort_num`, text on `sort_text`, a date's start on both, a list as its
  items' text with its length), so filters and sorts are KD's SQL on the
  result type; the query evaluates nothing (a test counts evaluations around
  it). A volatile formula is never stored, and the query refuses it in a
  sort or filter (422 `invalid_filter`).
- A row's `errors[prop]` says why a computed value is empty and `stale`
  lists the ones waiting. Renaming a property rewrites `prop("Old")` in the
  database's formulas; deleting one leaves its readers answering
  `unknown_property`.
- Events `database.property.created`, `.updated` and `.deleted` for every
  property change.
- An independent review (PR #146) found one blocker, fixed: a formula could
  read a relation (`prop("Rel")`) and so store the titles of rows its author
  cannot read. A formula no longer sees relations (design §1.5: a rollup
  walks a relation, and making one needs read on its database); list
  rollups (`show_original`, `show_unique`) leave out rows restricted on
  their own page. Should-fixes, fixed with tests: only the written row is
  computed in the write's batch and the rows that read it follow right after
  (so a big fan-out cannot fail the write); writes are chunked under D1's
  value limit, lists keep 200 items and a request reads at most 50,000
  links; a diamond computes a row twice so both paths see the new value; a
  rollup over a value still waiting stays waiting instead of storing a
  fresh wrong one; a formula whose input changed type answers
  `type_mismatch`; any config change marks its readers stale; a rollup over
  a deleted relation or target answers `unknown_property`; a purge deletes
  the row's values; a dependency chain too long to follow is refused.

## KA-4 — as built

- The "+" menu offers Relation, Rollup and Formula, each opening its dialog
  (`components/databases/property-dialogs.tsx`): a relation picks a
  database by search (or this one), "1 page / No limit" and "Show on <db>";
  a rollup is three selects (relation, property, calculate), offering only
  the calculations that fit; a formula is a monospace editor coloured by
  `@saas/formula`'s tokenizer over a transparent textarea, the properties on
  the left (click inserts `prop("Name")`), the functions with one-line
  signatures, and the first row's result under it as you type; an error
  shows with its column underlined and blocks Done. A rollup's or formula's
  column menu has "Edit rollup" / "Edit formula".
- Cells (`components/databases/computed-cells.tsx`): a relation shows its
  linked rows as quiet chips (three, "+N", "N without access" in faint
  text, from the query's `relations` and `related`) and edits in a picker
  over the related database (search, recent rows, "New page in <db>"); a
  rollup or formula is read-only text in its result's format, faint while
  stale, with a small warning icon whose title says why it is empty. A
  formula using now() is evaluated in the browser with the same package.
  The logic is `lib/database-computed.ts`, tested in jest (15 cases).
- `POST /databases/{id}/aggregate` (`handlers/aggregate.ts`): `{ viewId |
  filter, groupByPropertyId, dateUnit, aggregate: { fn, propertyId },
  limitGroups ≤ 50 }` → `{ groups: [{ key, label, value, count }], total,
  rowCount, truncated }`, one grouped SQL statement plus one for the total,
  on the query's filter compiler and index. Grouping by a relation names
  only rows the caller can read; the rest are one "Without access" group.
  Read connections may call it. SDK `client.databases.aggregate`.
- MCP: `add_property` takes relation (`relatedDatabaseId`, `twoWay`),
  rollup (`relation`, `rollupOf`, `calculate`) and formula (`formula`);
  `update_row` takes relation values as row ids; computed ones are refused;
  `get_database` says what each relation links to, each rollup's
  calculation and each formula's source and result; `query_database`'s
  filter help names the relation and computed operators; new
  `aggregate_database` ("how many tasks are open per assignee?"). The
  manifest test pins 26 tools.
- An independent review (PR #153) found no injection, leak or XSS; fixed
  from it, with a test: the "Without access" group counts a row once
  however many hidden rows it links to (one exact statement), and hidden
  groups no longer push readable ones out; text groups by its exact value;
  the picker's "New page" replaces the link of a one-page relation, and a
  one-page relation linked to a row the caller cannot read says so instead
  of failing; the rollup dialog resets its property when the relation
  changes.
- **Not checked on stage yet** (needs a signed-in browser): making a two-way
  relation and linking rows with the picker, seeing the links on both
  databases' row pages; the formula editor's preview and error underline;
  stale values showing faint. Parity row 38 stays unticked until it is
  verified on prod.

## KA-5 — as built

- `kp_db_views` takes `timeline` and `gallery` (`VIEW_TYPES`), their config
  checked in code: timeline `startPropertyId`, `endPropertyId` (a property,
  or null for the start's own end), `zoom` (week, month, quarter, year),
  `showTable`; gallery `cardPreview` (cover, content, none), `cardSize`
  (small, medium, large), `fitImage`. Both keep KD's filter, sorts and
  visible properties.
- `POST …/query` with `previews: true` adds each row's `cover` and
  `preview` (the first image block of its body, from `kp_blocks`).
- Timeline (`timeline-view.tsx`, logic `lib/database-timeline.ts`, 7
  tests): a table of titles on the left (a toggle; hidden on a phone), the
  axis (days, Mondays or months by zoom) with today in the accent, a bar
  per row; drag a bar to move both dates, an edge to change one; a row
  with no date waits in "No date" and is dragged onto the axis. The window
  asks the query for its own days (and 90 before, for long bars).
- Gallery (`gallery-view.tsx`): cards 180/260/320px wide on a grid that
  shrinks to one column at 375px; the preview is the cover (a preset
  gradient, or the file) or the body's first image, `fitImage` contains it;
  then the title and the visible properties, one line each.
- The view bar offers Timeline (dates menu: start, end) and Gallery (card
  menu: preview, size, fit).
- **Not checked on stage yet** (needs a signed-in browser): a drag holding
  after reload, the No date tray, the gallery's previews, 375px, dark mode.

## KA-6 — as built

- `kp_db_views` takes `chart` with `chartType` (bar, line, donut, number),
  `groupByPropertyId` (a property, or created time, created by, title),
  `dateUnit`, `aggregate` (`{ fn: count | sum | average | min | max,
  propertyId }`), `orientation` and `sortGroups`, checked in code.
- The chart view (`chart-view.tsx`) reads KA-4's aggregate route and draws
  inline SVG from `lib/charts.ts` (nice scale, bars, line points and path,
  donut arcs with an "Other" past eight, the rows-behind-a-group filter; 7
  jest tests): bars and points in the accent, donut slices in its tints, the
  grid in the divider token, a single number in large type. Hover shows a
  value (`<title>`); clicking a bar, point or slice lists its rows (up to
  50, with the total) in a dialog. A settings popover in the view bar sets
  type, group, value, sort, orientation and date bucket.
- Timing: locally 5,000 rows group by status in one statement, well under a
  second (`aggregate.test.ts`). On stage,
  `tests/api-edge/scripts/database-aggregate-timing.mjs` makes a 5,000-row
  database and times the bar chart's aggregate (limit 1 s); it needs a
  signed-in token, so it has **not been run yet**.
- **Not checked on stage yet**: the four charts in light and dark, clicking
  a bar for its rows. Parity row 39 stays unticked until verified on prod.

## KA-7 — as built

- Migration `450_pages_forms`: `kp_form_links` (slug, organization, view,
  database, creator, revoked, and the day and its count).
- A form is a view of type `form` whose `config.form` holds the title,
  description, questions (`propertyId`, label, help, required), access
  (members or public), `closedAt` and confirmation, checked in code: a
  question asks the row's name or a property of an askable type (not
  rollup, formula, created or edited fields or files); a person or relation
  only on a members' form.
- `PUT|DELETE …/views/{view}/form-link` (edit on the database) makes or
  revokes the public link (24 random url-safe characters); `POST
  …/views/{view}/submissions` lets a member who can read the database
  answer (an agent may not); events `database.form.published`,
  `.unpublished` and `database.row.created` with `via: "form"`.
- The public side: `apps/api-edge/src/public-forms-facade.ts` answers
  `GET /v1/public/forms/{slug}` and `POST …/submissions` with no session,
  reads the body with a 16 KB cap, and forwards to
  `/v1/internal/pages/forms/{slug}[/submissions]` with `x-internal-caller:
  api-edge` and `x-client-ip` only; pages-worker answers those paths to
  api-edge on its internal host alone (404 to anyone else). The family
  `public_forms` allows 10 a minute per client IP and 120 a minute per form;
  pages-worker allows 1,000 submissions a form per UTC day (one atomic
  statement, 429 past it). A revoked link or a closed form answers 410
  `form_closed`.
- A submission maps answers to the form's questions only (anything else is
  ignored), checks each against its property (422
  `property_type_mismatch`, or `validation_failed` for a missing required
  answer, before anything is written), makes the row as the form
  (`created_by` = `view_…`), computes its rollups and formulas, and answers
  `{ submitted: true }` — never row data (a test sweeps every public answer
  for titles, values and row ids).
- The app: the form view (`form-builder.tsx`) edits the questions in one
  column (up/down, required, label, help, add, remove), sets who can answer,
  gets and revokes the link, and previews the form, which a member can
  answer there. `/f/[slug]` (`public-form-screen.tsx`) is the public form:
  640px column, 30px title, Submit, the confirmation, a faint "Made with
  Keeper"; no referrer, not indexed. Shared renderer `forms/form-fields.tsx`;
  logic `lib/database-forms.ts` (5 jest tests).
- Turnstile (risk KA-E) is not built: the owner has not decided on it, and
  forms rely on the limits.
- An independent review of the public route and the internal caller check
  passed with no blockers (recorded in the PR). Fixed from it, with a test:
  a form made members-only revokes its link, so making it public again
  gives a new address and a leaked one never returns; the limiter keys only
  a 24-character slug. Accepted: a member who can only read a database can
  add a row through its form (that is what a form is for), and on a
  members' form can name any `usr_…` id in a person answer, as an editor
  can; the daily count is taken just before the row is written, so a failed
  write can use a slot; Turnstile waits for the owner (risk KA-E, now saying
  so).
- **Not checked on stage yet** (needs a browser): building a form, opening
  `/f/<slug>` signed out, submitting it, the row "Created by Form", a burst
  answered 429, 375px.

## Departures from the design

- **KA-2: a relation's config also holds `side`** (`forward` owns the
  links, `reverse` reads them), and its ids are public (`pg_…`, `prop_…`).
- **KA-2: the stored count includes links to trashed rows** until they are
  purged (purge lowers it): "is empty" and a sort by count treat a link to a
  trashed row as a link. The cell and the relations route skip it.
- **KA-2: deleting a forward relation property also deletes its reverse**,
  so it needs edit on both databases.
- **KA-2, accepted from the review:** a link made from the reverse side
  shows in the source row's cell though the caller needs only read on that
  row (as in Notion); a filter `contains <row id>` naming a row the caller
  cannot read still matches (the hidden count already says a link exists);
  the reverse property is named after the source database by default; two
  concurrent link writes can both pass the limit-one check.
- **KA-2: no `database.property.created` event**: KD's property routes write
  none, and the relation follows them; KA-3 adds the events for all property
  changes.
- **KA-3: the formula AST is not stored**: the source is compiled again when
  values are computed (cheap, and a stored AST could not drift from it).
- **KA-3: only a value write's own row is computed in its batch**; the rows
  that read it, and everything after a link change, a new row, a title
  change or trash/restore, are computed in a second batch right after, in
  the same request. If that batch fails the rows are marked stale for the
  next query.
- **KA-3, accepted from the review:** a rollup's aggregate includes rows the
  viewer cannot open (risk KA-F); two concurrent writes feeding one rollup
  can leave it one change behind until its next input changes; the cycle
  check can race with a second concurrent property change; renaming a
  property to or from "Name" changes what `prop("Name")` reads.
- **KA-3: the title is the property "Name"** in formulas (unless a property
  is named Name), and its dependency key is `title:<database>`.
- **KA-3: on the server a person reads as their id** (`name()` gives the
  `usr_…` id and `email()` empty): pages-worker does not read members.
- **KA-3: text read by a formula is cut at 2,000 characters**, the
  language's text limit, rather than failing the formula.
- **KA-3: percent rollups store a fraction** (0.5 for half); the app formats
  it.
- **KA-7: a form's config sits under `config.form`**, not at the top of the
  view config, so its `title` and `description` cannot be mistaken for
  another view's keys. The row's name is a question (`propertyId: "title"`).
- **KA-7: the public form page is rendered in the browser**, not on the
  server for its first paint (KS's `/s/[slug]` precedent has not landed);
  it is `noindex` and sends no referrer.
- **KA-7: the members' route needs read on the database**, not edit: a form
  is how a member who cannot edit the database adds a row to it.
- **KA-5: the timeline moves by arrows and Today, not by scrolling**; each
  window asks for its own rows. The zoom buttons sit in the timeline's own
  row rather than the view bar.
- **KA-5: timeline rows are one line each** (no lanes), as Notion's
  timeline table; grouping a timeline by a property is not built.
- **KA-4: the aggregate route lands with KA-4**, not KA-6, because
  `aggregate_database` needs it; KA-6 adds the chart view on it. It also
  takes `dateUnit` (day, week, month, year) for a date group, and answers
  `count` per group beside the value.
- **KA-4: the formula editor is a dialog from the column menu**, and the
  relation picker searches databases through the workspace search (so a
  database shows once indexed).
- **KA-1: `empty(x)` is true for empty, `""` and `[]` only**, not for 0 or
  false as in Notion: a zero budget or an unchecked box is a value.
- **KA-1: `day(d)` is the day of the month** (1–31), and `month(d)` is 1–12.
  Notion's `day()` is the weekday; `formatDate(d, "ddd")` gives that.
- **KA-1: dates are UTC on both sides**, `today()` included, so the server
  and the browser agree; a formula never sees the viewer's time zone.
- **KA-1: a left-leaning chain of one operator level is one level deep**
  (`a + b + c + …`), so a sum of 60 properties parses; nesting that
  recurses (parentheses, calls, `^`, unary) still stops at 32.
- **KA-1: `sort` costs a quarter step per comparison**, so one sort of a
  1,000-item list leaves room in the 10,000-step budget.
- **KA-1: `contains` also takes a list** (then it is `includes`), and
  `concat` joins lists as well as text, as Notion's 2.0 functions do.
- **KA-1: text joined with `+` formats the other side** (`"Total: " + 3`);
  `+` between two non-text values needs numbers.
