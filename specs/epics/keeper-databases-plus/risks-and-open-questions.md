# keeper-databases-plus — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a
mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we
carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence),
**OPEN** (the owner's call; says who decides).

## KA-A — KD may put CHECK constraints on type columns (RISK)

SQLite cannot alter a CHECK constraint; a `type IN (…)` check on
`kp_db_properties.type` or `kp_db_views.type` would force a table rebuild
(create, copy, drop, rename) to add `relation` or `timeline`, which the
migration runner's no-transaction, statement-by-statement application makes
risky. Mitigation: ask KD, before its migration lands, to validate types in
code against lists in `packages/contracts` and keep no CHECK on those columns
(`kp_pages.kind` already shows the cost). If KD's migration has the CHECK
anyway, KA-2 carries the rebuild as its own migration, written to be safe to
re-run, and tested on a copy of the stage database first.

## KA-B — materialize computed values, or compute at query time (RESOLVED)

Materialize. A view query stays the single indexed SQL statement KP-N
requires, and the 5,000-rows-under-a-second bar from KD holds. Computing at
query time would mean either evaluating formulas in SQL (a second evaluator
that must agree with the first, and user expressions inside SQL) or loading
every row into the Worker to evaluate, sort and page. The cost is write
amplification on rollups, bounded by the 200-row fan-out cap and the stale
recompute (design §1.6).

## KA-C — a rollup fans out to many rows (RISK, mitigated)

A row related to 10,000 others makes one edit touch 10,000 rollups. The
request recomputes 200 and marks the rest stale; queries clear 500 stale rows
each before they run. Worst case a large view shows a slightly old rollup for
a few queries. A database whose stale count stays above 5,000 is logged with
its id so it can be looked at.

## KA-D — Keeper's formula language is not Notion's (ACCEPTED)

It is close to Notion's formulas 2.0 for the common functions, but has no
lambdas, no `let`, no regex and no relation walking (design §1.5). Formulas
imported from Notion (keeper-release imports only CSV, risk KP-O) arrive as
text anyway. The gain is a language whose cost per row is bounded and that
runs identically on both sides. Revisit lambdas over lists after a quarter of
use, if people ask for them, with a per-list step budget.

## KA-E — spam through public forms (OPEN: the owner decides on Turnstile)

Rate limits by IP and per form per day stop a simple flood, not a distributed
one. Cloudflare Turnstile would stop most bots, is free, and needs a site key
and a secret (`TURNSTILE_SECRET_KEY`) per environment. The owner decides
whether to create the Turnstile widget; until then forms rely on the limits.
As built (KA-7), no Turnstile check exists yet: it waits for that decision.
Known cost meanwhile: someone holding a form's link can use up its 120 a
minute and 1,000 a day from a handful of addresses, holding off real answers
until the next UTC day; revoking the link and sharing a new one stops it.

## KA-F — rollups can show aggregates over rows the viewer cannot open (ACCEPTED)

A computed value is stored once per row, not per viewer, so a "sum of budget"
over related rows includes rows restricted from the person looking at it.
Notion behaves the same way. Limits: creating a rollup needs read access to
the target database, the relation cell itself hides titles the viewer cannot
read, and the rollup's definition (which property, which function) is visible
so nothing is disguised. Recorded in the self-host and sharing docs.

## KA-G — charts in SVG of our own, or a library (RESOLVED)

Keeper's own small SVG module for four chart types. Recharts or similar would
add 100 KB or more to the app, bring its own styling to override, and offer
far more than four chart types need. The module is plain TypeScript with the
geometry in testable functions (the app's jest suite has no DOM).

## KA-H — a form is a view, not its own object (RESOLVED)

Notion makes a form a view of the database, and so does Keeper: it reuses
`kp_db_views`, the views tab bar, and sharing of the database. A separate
`kp_forms` table was rejected; it would duplicate the property list and the
access rules for no gain. The cost: a public form's slug lives in its own
table, `kp_form_links`, because a view has no public address.

## KA-I — relation values when a target row is trashed (RESOLVED)

The `kp_row_relations` rows stay; the cell and rollups skip trashed targets
(the recompute treats a trashed row as absent), and restoring the row brings
the link back. Purging a row deletes its relation rows in the purge batch in
both directions.
