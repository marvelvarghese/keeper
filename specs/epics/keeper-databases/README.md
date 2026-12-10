# Epic: keeper-databases (KD)

**Keeper has pages but no databases, and a Notion user lives in databases: a
task list, a content calendar, a reading list. This epic builds them on the
rule keeper-core already wrote into `kp_pages`: a database is a page of kind
`database`, and each row is a child page of kind `row`, so rows get bodies,
history, comments, sharing and search with no extra code. The idea that keeps
it fast on D1 is that every value is also written to a typed column
(`sort_text`, `sort_num`) with an index, and the one query route turns a
view's filters and sorts into SQL over those columns only. JSON is stored,
never filtered.**

When this ships a member makes a database from the slash menu, gives it
properties of fifteen types, and looks at the same rows as a table, a board
grouped by status, a list or a calendar, each view with its own filters and
sorts. A row opens from the right as a page. A database can sit inline in a
page. Home shows the member's open tasks from every database. An agent asks
"what is overdue in Tasks?" and adds a row over MCP.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KD** (KD1–KD4) |
| Owner(s) | `apps/pages-worker` (properties, values, views, the query) · `packages/db` (migration, repository) · `apps/api-edge` (routes) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (views, the row peek, the inline block, My tasks) · `apps/mcp-worker` (five tools) |
| Builds on | keeper-core KP1 as built; `keeper-mcp` (KM) for the MCP worker, the tool framework and `packages/blocks`; `keeper-files` for the files property; `keeper-collab` for comments and history on rows (free, not required) |
| Changes | Adds four tables and a row-people index table in one migration, about twelve pages-worker routes, a databases client in the SDK, the database screens, one custom BlockNote block, a Home section and five MCP tools. `kp_pages` keeps its columns. |
| Decisions locked | (1) A row is a page; its title is the row page's title, not a value. (2) Filters and sorts run only on `sort_text` / `sort_num` and indexed columns; `value` JSON is never in a `WHERE`. (3) The query route is the only reader of rows for views, Home and MCP. (4) The inline database block is registered in the browser's schema and in pages-worker's server editor schema in the same pull request. (5) Rows never appear in the sidebar tree. |
| Gate | KD1 is visible only through the API. KD2 is the first screen. |
| Shipped as | |

## Read order

1. `design.md` — the tables, the query, the routes, the screens, the tools, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KD1 — the database resource | tables, typed values, property/view/row routes, the query route, edge and SDK | 5,000 rows answer a two-condition query in under 300 ms at the edge on stage |
| KD2 — the table view | the database page, table view, cell editors, view bar with filter, sort, properties | 5,000 rows open as a table in under a second on stage |
| KD3 — board, list, calendar and the row page | three more views and the side peek | one database works in four views; a row opens as a page |
| KD4 — inline databases, My tasks and agents | the inline block, Home's My tasks, five MCP tools | an agent answers "what is overdue" and adds a row; rows 22-27 verified |
