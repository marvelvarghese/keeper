# keeper-databases-plus — implementation plan

Milestones land in order unless the sequencing note says otherwise. Each task
is one pull request on an `orun/KA-n-<slug>` branch with the `Orun-Task: KA-n`
trailer, created in Orunbase with its contract before the branch
(`docs/keeper/STATE.md` §5). A milestone is ✅ when its "done when" list is
true on stage and its parity rows are verified on prod, recorded in
`IMPLEMENTATION-STATUS.md` and `specs/epics/keeper-core/parity-check.md`.

## KA1 — relations, rollups and formulas

First the language, alone and fully tested, because both the server and the
app import it. Then relations in pages-worker (migration
`NNN_pages_relations`: `kp_row_relations`, `kp_formula_deps`, the three
`kp_row_values` columns), then the recompute that materializes rollups and
formulas, then the screens. `packages/formula` is a new turbo-package component
with its vitest suite under the `verify` profile so it gates.

**Done when**
- `@saas/formula` parses, checks and evaluates every function in design §1.5, refuses everything listed as out, and holds its limits; its suite runs in CI
- on stage a relation with "show on the other database" appears on both databases, and linking from either side shows on the other
- a rollup "count of open tasks" on Projects changes within the same request when a task's status changes
- a formula property is sortable and filterable in a view, and the query that returns it evaluates nothing (asserted in the worker test)
- a formula that refers to itself through a rollup is refused with the cycle named
- a member who cannot read some related rows sees "N without access" in place of their titles

**Tasks**
- KA-1: the formula language package (parser, checker, interpreter, limits)
- KA-2: relation properties, `kp_row_relations`, two-way, relation filters
- KA-3: rollup and formula properties materialized server-side, with the fan-out and stale recompute
- KA-4: the app: relation picker and cells, rollup and formula editors, agent tool schemas

## KA2 — timeline, gallery and chart views

Three view types. Timeline and gallery are mostly app work over the existing
query route; the chart view needs the aggregate route in pages-worker, which
also gives KD's table footers a server-side count and sum.

**Done when**
- a Tasks database shows as a timeline by a date range; dragging a bar moves both dates and survives reload
- the same database shows as a gallery with the first image of each row's body as the preview
- a bar chart of tasks per status over 5,000 rows renders in under a second on stage, and clicking a bar lists its rows
- a line chart of a number property summed by month, and a single-number chart, render in light and dark

**Tasks**
- KA-5: timeline and gallery views
- KA-6: the aggregate route and the chart view

## KA3 — forms

A form is a view. Members-only forms go through the normal pages facade; the
public side is a session-less facade on the edge and an internal route on
pages-worker, built to never read rows. This task changes the public surface
of the edge and gets an independent review before merge.

**Done when**
- a member builds a form from a database's properties, reorders questions and marks one required
- its public link opens signed out at `/f/<slug>` on stage; submitting creates a row "Created by Form"
- a submission naming a property the form does not ask is stored without it, and an invalid value answers 422
- the eleventh submission in a minute from one address answers 429; a revoked link answers 410
- an independent review of the public route passed, recorded in the PR

**Tasks**
- KA-7: form views, the form builder, public links and the public submission route

## Sequencing note

KA needs keeper-databases (KD) complete: its tables, query route and views
are what KA extends. It needs keeper-sharing (KS) for the effective-grant
check that hides related rows, and for the public route pattern
(`/v1/public/pages/{slug}`) that the public form copies; if KS has not landed,
KA-2 hides nothing and KA-7 waits. keeper-mcp (KM) is needed only for KA-4's
tool schema changes. Inside the epic: KA-1 before KA-3 and KA-4; KA-2 before
KA-3; KA2 and KA3 are independent of each other and can run in either order or
in parallel. Nothing waits on a provider; Turnstile (KA-E) is optional.
