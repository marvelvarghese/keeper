# Epic: keeper-databases-plus (KA)

**After keeper-databases (KD) a Keeper database is a good table of typed
values, but each database is an island: a task cannot belong to a project, a
project cannot count its open tasks, and nothing can be computed. This epic
adds what makes Notion databases a tool rather than a spreadsheet: relations,
rollups, formulas, then timeline, gallery and chart views, and forms that add
rows. The idea that keeps it fast on D1 is that every computed value is
materialized: a rollup or formula is evaluated on the server when its inputs
change and stored in the same typed columns KD already filters and sorts on, so
a view query never evaluates anything.**

This is for a team that already runs its work in Keeper databases and wants to
link them (projects and tasks, clients and invoices) and see them over time.
When it ships they can relate two databases both ways, roll a value up across
the relation, write a formula in a small, documented language, see rows on a
timeline, as cards or as a chart, and collect rows from anyone with a form.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KA** (KA1–KA3) |
| Owner(s) | `packages/formula` (the language) · `apps/pages-worker` (relations, computed values, aggregates, form submissions) · `apps/api-edge` (the public form route) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (property editors, three views, form builder and public form) |
| Builds on | keeper-core KP1 as built · keeper-databases (KD): `kp_db_properties`, `kp_row_values`, `kp_db_views`, the query route · keeper-sharing (KS): the effective-grant check and the public route pattern |
| Changes | Adds one package, four tables, three property types, three view types and a public form route. KD's tables gain columns, never lose them. |
| Decisions locked | (1) Computed values (rollup, formula) are materialized into `kp_row_values` on write; queries never evaluate. (2) The formula language is Keeper's own small grammar, interpreted by one TypeScript package used on the server and in the browser; no `eval`, no regular expressions from users, no lambdas. (3) A relation is rows in `kp_row_relations`, not JSON in a cell; the reverse side reads the same rows. (4) A form is a view of type `form`; a public form writes through an internal route with no session and never reads rows back. (5) Charts aggregate in SQL on the server; the browser draws them in plain SVG. |
| Gate | KA1 is user-visible from its third task. KA2 and KA3 can land in either order. |
| Shipped as | |

## Read order

1. `design.md` — the tables, the formula grammar, the routes, the screens, what is out
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KA1 — relations, rollups and formulas | `packages/formula`; `relation`, `rollup`, `formula` property types; materialized computed values; property editors | a project counts its open tasks through a two-way relation, and a formula sorts and filters on the server |
| KA2 — timeline, gallery and chart views | three view types; a server aggregate route; SVG charts | tasks move on a timeline by drag; a bar chart over 5,000 rows renders in under a second |
| KA3 — forms | form view, form builder, public link, rate-limited public submission | a signed-out visitor submits a form and the row appears; the form cannot read rows |
