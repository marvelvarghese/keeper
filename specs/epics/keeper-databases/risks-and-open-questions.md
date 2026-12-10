# keeper-databases — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided, with why),
**ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now),
**OPEN** (the owner's call; says who decides).

## KD-A — 5,000 rows in under a second on D1 (RISK, mitigated)

The budget is about 300 ms for the query at the edge, the rest for the
browser. Mitigation: filters and sorts only touch `sort_text`/`sort_num`
through `(database_id, property_id, …)` indexes and the new
`kp_pages_database_rows_idx`; the first page is 100 rows; the count is one
separate query asked once; the table is virtualised. KD-3 proves the plan in
`node:sqlite` with `EXPLAIN QUERY PLAN` showing index use, and KD1's done-when
measures it on stage. If stage misses, the next lever is a covering index per
common sort (title, position), not caching.

## KD-B — D1's 100-parameter limit (RESOLVED)

A filter is capped at 20 conditions and 3 sorts, and every list-valued
operand is one JSON parameter read with `json_each`. The worst case is under
70 parameters. Reading values for a page of rows uses `selectWhereIn`, which
chunks. A test builds the largest allowed filter and counts the parameters.

## KD-C — multi_select and person "contains" scan (ACCEPTED)

These two test membership in a JSON array with `json_each`, which scans that
property's values within one database. At 5,000 rows it is a few
milliseconds. A per-option index table (like `kp_row_people`) would make it
indexed; it is built for people (My tasks needs it across databases) and not
for options until a database is large enough to show it.

## KD-D — the block schemas drift (RISK, mitigated)

The server reads documents with its own schema, and y-prosemirror deletes,
from the document it reads, any node its schema lacks (see
`apps/pages-worker/src/doc/editor.ts`). The stored document is safe on the
server (projection reads a copy), but a browser tab running an older app
build would delete a `database` block on load and save the deletion.
Mitigation: the block config is one module both sides import; KD-10 ships
the block in both schemas with the slash items hidden, and only a later
deploy shows the items, so every open tab has reloaded onto a build that
knows the block. The page's history (version rows) restores a block lost
anyway.

## KD-E — offset pagination shifts under writes (ACCEPTED)

A row created or re-sorted while a member scrolls can repeat or skip one row
at a page boundary. Notion shows the same. The table re-queries when it
writes, so a member's own edits never cause it.

## KD-F — the row title is not a property (RESOLVED)

keeper-core listed the property types without a title. A row is a page, and
its title is `kp_pages.title`, already searchable and shown in breadcrumbs.
Storing it again as a value would make two sources for one string. The table
shows it as the first, unhideable column "Name".

## KD-G — property type changes (SETTLED)

Changing a type means converting every value and its typed columns. KD makes
`type` immutable; a member deletes and re-adds. Revisit when someone asks.

## KD-H — an agent's dates and option names (RESOLVED)

Agents write "Friday" and misspell options. The tools accept ISO dates only
and option names that exist; an unknown option is an error that lists the
valid ones. Turning "Friday" into a date is the client model's job, which it
does well.

## KD-I — keeper-core's "later keeper-databases" rows (RESOLVED)

keeper-core's parity map sent relations, rollups, formulas, timeline,
gallery, forms and charts (rows 38-39) to a later epic called
`keeper-databases`. That slug became this KP4 epic when the roadmap was split
one epic per milestone. Those rows go to `keeper-databases-plus` (KA); this
epic does not claim them.

## KD-J — a database's rows in the sidebar (RESOLVED)

Rows are children of the database page so the tree's position index and
subtree trash work for them. The tree route skips `kind = 'row'`; the sidebar
shows a database with no expand chevron for rows. Rejected: a separate parent
for rows, which would need its own trash and ordering code.

## KD-K — who may change a shared view (SETTLED)

A filter change saves the view for everyone who can edit the database, as in
Notion. Per-member view state (a private filter) is not built. Revisit with
keeper-sharing's view-only members: they can change filters locally, not
save them.
