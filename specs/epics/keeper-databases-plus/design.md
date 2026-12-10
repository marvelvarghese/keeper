# keeper-databases-plus — design

Everything here sits on keeper-databases (KD) as keeper-core's design §1
describes it: a database is a `kp_pages` row of kind `database`, its rows are
child pages of kind `row`, properties are `kp_db_properties`, cell values are
`kp_row_values` (with the typed copies `sort_text` and `sort_num` that make a
filter or sort an indexed query, risk KP-N), and views are `kp_db_views`. If KD
lands those under other names or shapes, this epic follows KD and records the
difference in `IMPLEMENTATION-STATUS.md`.

Baseline rules hold throughout: ids are UUID `TEXT` shown as `<prefix>_<32hex>`,
timestamps are ISO-8601 `TEXT`, every statement in a migration is re-runnable,
no triggers, every query scopes by `org_id`. Migrations take the next free
number in tens when the task lands (`200_pages_core` is taken; the near-term
epics take the numbers after it), named `NNN_pages_<what>`.

## 1. The resource

### 1.1 New property types

KD's property types are the fifteen in keeper-core §1. KA adds three:

| type | `kp_db_properties.config` (JSON) | Stored value |
|---|---|---|
| `relation` | `{ targetDatabaseId: "pg_…", reversePropertyId: "prop_…" \| null, limit: "one" \| "many" }` | rows in `kp_row_relations`; a `kp_row_values` row with `sort_num` = the count, so "is empty" and sort by count stay indexed |
| `rollup` | `{ relationPropertyId, targetPropertyId, fn }` with `fn` one of `count`, `count_values`, `count_unique`, `count_empty`, `count_not_empty`, `percent_empty`, `percent_not_empty`, `sum`, `average`, `median`, `min`, `max`, `range`, `earliest`, `latest`, `date_range`, `checked`, `unchecked`, `percent_checked`, `show_original`, `show_unique` | a computed `kp_row_values` row |
| `formula` | `{ source: "…", ast: {…}, resultType: "number" \| "text" \| "boolean" \| "date" \| "list", volatile: boolean, dependsOn: ["prop_…"] }` | a computed `kp_row_values` row, unless `volatile` |

Two-way relations: creating a relation with "show on the other database" makes
two `kp_db_properties` rows, one in each database, each naming the other as
`reversePropertyId`. Both read the same `kp_row_relations` rows, one from each
end, so there is nothing to keep in step. A self-relation (a database to
itself, e.g. "parent task") is allowed and is one-way only.

### 1.2 New tables

```
kp_row_relations              one link from a row to a row, owned by a relation property
  org_id          text        the workspace
  property_id     text        prop_… on the source database
  row_id          text        pg_… the source row
  target_row_id   text        pg_… a row of the target database
  position        text        fractional index: the order the links show in the cell
  created_at      text
  PRIMARY KEY (property_id, row_id, target_row_id)
  INDEX (org_id, target_row_id, property_id)        the reverse side, and the rollup fan-out

kp_formula_deps               which computed property must be recomputed when what changes
  org_id          text
  property_id     text        prop_… a rollup or formula
  depends_on      text        prop_… a property of the same database (formula) or of the target database (rollup)
  via_relation    text        prop_… the relation crossed, null for a same-row dependency
  PRIMARY KEY (property_id, depends_on)
  INDEX (org_id, depends_on)
```

### 1.3 Columns added to KD's tables (ALTER TABLE … ADD COLUMN)

```
kp_row_values.computed    integer  1 for a rollup or formula value, written only by the recompute
kp_row_values.stale       integer  1 when a fan-out stopped at its cap; the next query of the database recomputes it
kp_row_values.error       text     null, or a formula error code (`type_mismatch`, `step_limit`, `div_zero` shown as empty, …)
```

### 1.4 New view types

`kp_db_views.type` gains `timeline`, `gallery`, `chart` and `form`. Their
`config` JSON:

```
timeline  { startPropertyId, endPropertyId | null, zoom: "week" | "month" | "quarter" | "year",
            groupByPropertyId | null, showTable: boolean, filters, sorts }
gallery   { cardPreview: "cover" | "content" | "none", cardSize: "small" | "medium" | "large",
            fitImage: boolean, visiblePropertyIds, filters, sorts }
chart     { chartType: "bar" | "line" | "donut" | "number", groupByPropertyId | null,
            aggregate: { fn: "count" | "sum" | "average" | "min" | "max", propertyId | null },
            orientation: "vertical" | "horizontal", filters, sortGroups: "value" | "label" }
form      { title, description, questions: [{ propertyId, label, help, required }],
            access: "members" | "public", slug | null, closedAt | null, confirmation: text }
```

`kp_form_links`, for the public side:

```
kp_form_links
  slug          text        24 random url-safe characters, the public address; PRIMARY KEY
  org_id        text
  view_id       text        view_… the form view
  database_id   text        pg_…
  created_by    text        usr_…
  created_at    text
  revoked_at    text        null while the link works
  day           text        the UTC date the count below is for
  day_count     integer     submissions that day; the daily cap reads it
  INDEX (view_id)
```

### 1.5 The formula language

One package, `packages/formula` (`@saas/formula`, no dependencies), exports
`parse(source) → Ast | ParseError`, `check(ast, schema) → TypedAst | TypeError`
(result type, volatility, dependencies), and `evaluate(typedAst, row, opts) →
Value`. pages-worker uses it to compute stored values; the app uses the same
build for the editor's live preview, for unsaved rows, and for volatile
formulas.

**Grammar** (the whole of it):

```
formula   := expr
expr      := or
or        := and   ( ("or"  | "||") and )*
and       := not   ( ("and" | "&&") not )*
not       := ("not" | "!") not | compare
compare   := sum   ( ("==" | "!=" | "<" | "<=" | ">" | ">=") sum )?
sum       := term  ( ("+" | "-") term )*
term      := unary ( ("*" | "/" | "%") unary )*
unary     := "-" unary | power
power     := postfix ( "^" unary )?
postfix   := primary ( "." name "(" args? ")" )*          method call: x.f(a) is f(x, a)
primary   := number | string | "true" | "false" | "empty"
           | "prop" "(" string ")"                          a property of this row, by name
           | name "(" args? ")"                             a function from the list below
           | "[" args? "]"                                  a list literal
           | "(" expr ")"
args      := expr ( "," expr )*
number    := digits ( "." digits )? ( ("e" | "E") ("+" | "-")? digits )?
string    := '"' ( any character but '"' or '\', or '\' followed by '"' '\' 'n' 't' )* '"'
name      := letter ( letter | digit | "_" )*
```

Types: `number`, `text`, `boolean`, `date` (a date, or a date range), `person`,
`page` (a related row), `list` of one of those, and `empty`. `prop()` of a
multi-select, person, files or relation property is a list; of a rollup or
another formula, that property's result type.

**Functions** (the allow-list; anything else is a parse error):

| Group | Functions |
|---|---|
| logic | `if(c, a, b)` `ifs(c1, a1, …, else)` `empty(x)` `not(x)` |
| text | `length` `concat` `join(list, sep)` `contains` `lower` `upper` `trim` `replace(text, find, with)` (literal find, first match) `replaceAll(text, find, with)` (literal) `substring(text, start, end?)` `startsWith` `endsWith` `repeat(text, n ≤ 100)` `format(x)` `toNumber(x)` |
| number | `add` `subtract` `multiply` `divide` `mod` `pow` `round(x, places?)` `floor` `ceil` `abs` `sqrt` `sign` `min(…)` `max(…)` `sum(…)` `mean(…)` `median(…)` |
| date | `now()` `today()` `dateAdd(d, n, unit)` `dateSubtract(d, n, unit)` `dateBetween(a, b, unit)` `dateStart(range)` `dateEnd(range)` `dateRange(a, b)` `formatDate(d, pattern)` (tokens `YYYY MM DD HH mm ddd MMM`) `parseDate(iso)` `year` `month` `day` `week` `hour` `minute` `timestamp(d)` `fromTimestamp(n)` |
| list | `at(list, i)` `first` `last` `slice(list, a, b?)` `unique` `includes(list, x)` `count(list)` `sort(list)` (natural order only) `reverse` `flat` |
| person, page | `name(p)` `email(p)` (person) and `title(r)` (related row) |

**Out, and why** (the Notion features this grammar does not have):

- Lambdas and the functions that take them: `map`, `filter`, `find`,
  `findIndex`, `some`, `every`, and `current`/`index`. They make the step cost
  of a formula depend on data in ways the step budget then has to cut short,
  and rollups cover the common cases.
- `let` and `lets`. Variables are sugar; without them the AST has no scopes.
- Regular expressions: `test`, `match`, regex forms of `replace` and
  `replaceAll`. A user-written regex can take exponential time (ReDoS) inside a
  Worker that is also serving other requests. `replace` takes a literal string.
- `style`, `unstyle`, `link`, `id`. Display concerns and identifiers; the cell
  renders the result plainly.
- Walking through a relation inside a formula (`prop("Project").prop("Owner")`).
  A rollup does that, materialized; a formula can read the rollup.
- `now()` and `today()` in a formula that is sorted or filtered on. Such a
  formula is `volatile`: it is never stored, the browser evaluates it for
  display, and the view editor does not offer it for sort, filter or group.

**The sandbox.** The evaluator is a tree-walking interpreter over the checked
AST. There is no `eval`, no `Function`, no `RegExp` built from user input, no
property access on host objects (values are a closed tagged union), and no
I/O. Limits, enforced by `check` and `evaluate`, the same on both sides:
source ≤ 2,000 characters; AST ≤ 500 nodes and ≤ 32 deep; ≤ 10,000 evaluation
steps per row; text results ≤ 2,000 characters; lists ≤ 1,000 items. Hitting a
limit yields `empty` with `error = "step_limit"` (or the matching code) on the
stored value, and the cell shows a faint warning icon with the reason on hover.
Division by zero is `empty`, as in Notion.

**Dependencies and cycles.** `check` returns the properties a formula reads.
Saving a rollup or formula writes its `kp_formula_deps` rows and is refused
(`422 validation_failed`, `details.fields.config = ["…would depend on itself"]`)
when the dependency graph, followed across relations up to three databases
deep, contains a cycle.

### 1.6 How computed values stay current

`recompute(rowIds, propertyIds?)` in `apps/pages-worker/src/db/compute.ts`:

1. A write to a row's values (KD's `PATCH …/pages/{rowId}/values`, a new row, a
   relation change, a row trashed or restored) computes, in the same request,
   the affected computed properties of that row in dependency order, and writes
   them in the same `executeBatch` as the change.
2. It then finds the rows whose rollups read the changed row
   (`kp_row_relations` by `target_row_id` joined with `kp_formula_deps` by
   `via_relation`) and recomputes those too, up to 200 rows in the request.
3. Past 200, the remaining rows' computed values are marked `stale = 1`. Every
   query of a database first recomputes up to 500 of its stale rows before it
   runs the SQL, so a view is never more than one query behind.
4. Changing a formula or rollup definition marks every row of the database
   stale; the property editor shows "Updating…" until the next queries clear
   it, and a database of 5,000 rows clears in ten queries.

Rejected: evaluating formulas at query time in SQL (D1's SQLite has no safe
way to run a user expression, and translating the grammar to SQL would make
two evaluators that must agree); recomputing everything in a cron (the
account's cron triggers are near their limit, baseline-map §8, and values
would lag by a minute).

## 2. The API

All routes are pages-worker's, behind the existing pages facade in
`apps/api-edge/src/pages-facade.ts` (new patterns added to its `ROUTES` table)
and in the `{ data, meta }` envelope. Authorization is KS's effective grant on
the database page: read for queries, edit for anything that changes schema or
values.

```
# Properties: KD's routes take the three new types
POST   /v1/organizations/{org}/databases/{id}/properties
       { name, type: "relation", config: { targetDatabaseId, twoWay: true, limit } }
       → { property, reverseProperty | null }
       { name, type: "rollup",   config: { relationPropertyId, targetPropertyId, fn } } → { property }
       { name, type: "formula",  config: { source } } → { property }  (422 with the parse or type error and its column)
POST   /v1/organizations/{org}/formulas/check     { databaseId, source } → { resultType, volatile, dependsOn, error | null }

# Relations
GET    /v1/organizations/{org}/pages/{rowId}/relations/{propertyId}?cursor=
       → { rows: [{ id, title, icon }], hidden: <count the caller cannot read>, nextCursor }
PUT    /v1/organizations/{org}/pages/{rowId}/relations/{propertyId}   { targetRowIds: [...] }   replace
POST   /v1/organizations/{org}/pages/{rowId}/relations/{propertyId}   { add: [...], remove: [...] }

# Query: KD's route gains relation and computed filters
POST   /v1/organizations/{org}/databases/{id}/query
       filter ops added: relation contains / does not contain / is empty; formula and rollup filter by result type

# Aggregate: for charts and for KD's column footers
POST   /v1/organizations/{org}/databases/{id}/aggregate
       { filter?, groupByPropertyId?, aggregate: { fn, propertyId? }, limitGroups ≤ 50 }
       → { groups: [{ key, label, value }], total, rowCount }

# Forms
PUT    /v1/organizations/{org}/databases/{id}/views/{viewId}/form-link   → { slug, url }  (creates or returns it)
DELETE /v1/organizations/{org}/databases/{id}/views/{viewId}/form-link              (revokes)
GET    /v1/public/forms/{slug}                    no session → { title, description, questions: [{ id, label, help, required, type, options }] }
POST   /v1/public/forms/{slug}/submissions        no session → 201 { submitted: true }
```

**Errors.** Baseline codes plus `formula_invalid` (422, with `details.at`,
the character offset), `relation_target_mismatch` (422, a target row not in the
target database), and `form_closed` (410).

**The public form route.** `apps/api-edge` gains `src/public-forms-facade.ts`,
copied from the session-less precedent `src/billing-webhooks-facade.ts`: no
`resolveActor`, the body read with a 16 KB cap, forwarded to pages-worker's
internal path `/v1/internal/pages/forms/{slug}/submissions` with
`x-internal-caller: api-edge` and `x-client-ip` (from `CF-Connecting-IP`).
pages-worker answers that path only with that header and refuses it from any
other caller. It looks up `kp_form_links` (revoked or `closedAt` past → 410),
maps answers to the form's questions only (any other key is ignored, so a
submitter cannot set a property the form does not ask), validates each against
the property type, and creates the row through the same code as KD's
`POST …/databases/{id}/rows`, with `created_by` = the form view's public id
(`view_…`) so the row reads "Created by Form: <title>". It never returns row
data. A members-only form needs a session and goes through the normal pages
facade as the member.

**Rate limits.** A new `RouteFamily` `public_forms` in `rate-limit.ts`. The
identity bucket is the anonymous one the limiter already makes
(`anon:<family>:<CF-Connecting-IP>`), at 10 per minute. The path carries no
organization, so the second bucket is keyed on the slug, at 120 per minute.
pages-worker also caps a form at 1,000 submissions a UTC day, counted in two
columns on `kp_form_links` (`day TEXT`, `day_count INTEGER`) updated in the
submission's batch. Turnstile is optional (risk KA-E).

## 3. The app

All in `apps/web-console-next`, in the UI brief's language: calm, one line per
row, no helper paragraphs.

- **Property editor** (KD's property menu): the type list gains Relation,
  Rollup and Formula.
  - *Relation*: pick a database (search by title), "Limit: 1 page / No limit",
    a toggle "Show on <other database>" with the reverse property's name.
  - *Rollup*: three selects in one row: Relation, Property, Calculate.
  - *Formula*: a dialog with a monospace editor (a plain `textarea` with
    syntax colouring from the package's tokenizer, no CodeMirror), the
    properties list on the left that inserts `prop("Name")` on click, a function
    list with one-line signatures, and the result of the first visible row
    under it, updated as you type. Errors show inline under the editor with the
    column underlined. No helper paragraphs; the function list is the help.
- **Cells**: a relation cell shows linked row titles as quiet chips (icon +
  title) and "+N" past three; "2 without access" in faint text when the caller
  cannot read some. Clicking opens a picker over the target database (search,
  recent rows, "New page in <db>"). A rollup or formula cell is read-only text
  in the result type's format; a stale value shows faint until refreshed.
- **Row page**: relation properties list their linked rows as links; the
  reverse property shows on the other database's rows.
- **Timeline view** (`components/databases/timeline-view.tsx`): a left table
  (toggle), a time axis with today in accent, bars from start to end date, drag
  a bar to move it, drag an edge to resize; rows with no date in a "No date"
  tray. Zoom control in the view bar. Scroll loads the next window through the
  query route with a date-range filter.
- **Gallery view** (`gallery-view.tsx`): cards on a grid (small 180px, medium
  260px, large 320px wide), the preview on top (the row's cover, or the first
  image block from KD's row body via `kp_blocks`, or nothing), the title and the
  visible properties below in one line each.
- **Chart view** (`chart-view.tsx`): bar, line, donut, or a single number,
  drawn as inline SVG by a small module of Keeper's own (`lib/charts.ts`), in
  the accent colour and its tints, with the axis and grid in the divider token.
  Data comes from the aggregate route. A settings popover from the view bar:
  type, group by, value (count or a number property with sum, average, min,
  max), sort. Hover a bar for its value; click it to open a table of those rows.
- **Form view** (`form-builder.tsx`): the database's properties as questions in
  a single column, drag to reorder, toggle required, edit label and help; a
  Share button with "Anyone with the link" (makes the slug) and "Workspace
  members"; a Preview. Properties that cannot be asked are not offered:
  rollup, formula, created and edited time and by, relation (in a public form),
  files (until a public upload exists).
- **Public form** `/f/[slug]`: centred 640px column, the form title (30px
  semi-bold), its description, the questions, a primary "Submit", and the
  confirmation line afterwards. No sidebar, no Keeper chrome except a faint
  "Made with Keeper" footer link. Works at 375px. Server-rendered for the
  first paint like KS's `/s/[slug]`.

## 4. MCP

keeper-mcp (KM) and KD give agents `get_database`, `query_database`,
`create_row`, `update_row`, `add_property`. KA changes their schemas, not the
tool list: `add_property` accepts `relation`, `rollup` and `formula`;
`query_database` accepts the new filter operators and returns computed values;
`update_row` takes relation values as arrays of row ids; `get_database` returns
each formula's source and result type. A new tool, `aggregate_database`, wraps
the aggregate route ("how many tasks are open per assignee?"). The tool
manifest test is updated with them.

## 5. Events, secrets and resources

Events through `appendPageEvent` in `apps/pages-worker/src/handlers/shared.ts`
(its `PageEventType` union grows): `database.property.created`,
`database.property.updated`, `database.form.published`,
`database.form.unpublished`, and `database.row.created` with
`payload.via = "form"` for a form submission. Computed-value recomputes are not
events. No secrets unless the owner turns on Turnstile (`TURNSTILE_SECRET_KEY`
as a runtime secret of pages-worker, KA-E). No new Cloudflare resource.

## 6. Parity rows

From `specs/epics/keeper-core/parity-check.md`: **38** (relations, rollups,
formulas) and **39** (timeline and gallery views, forms, charts). The ledger
names "keeper-databases" for both; this epic is that later work and ticks them.

## 7. Out of scope

- Notion formula features listed in §1.5 as out.
- Dependent selects, conditional form logic, file uploads in public forms
  (needs an anonymous upload path in keeper-files), form responses by email.
- Database templates and per-row templates (keeper-release owns templates).
- Sub-items and dependencies on the timeline (Notion's "blocked by" arrows):
  a self-relation covers sub-items; arrows are later.
- Chart types beyond bar, line, donut and number; dashboards of several charts
  (a page with several inline chart views is the dashboard).
- Cross-workspace relations.
