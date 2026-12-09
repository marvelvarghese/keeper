# keeper-core — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull
request on an `orun/KP-k-<slug>` branch with the `Orun-Task` trailer. A
milestone is marked ✅ here when its "done when" list is true and its rows in
`parity-check.md` are verified on prod, and recorded in
`IMPLEMENTATION-STATUS.md`. Every pull request is reviewed before it merges,
and merges only when every check is green.

## KP0 — the spec

This doc set, merged to `main` under `specs/epics/keeper-core`, with the
first contract under `tasks/`. The epic and its milestones are created in
Orunbase with `orun task epic create` and `orun task milestone create`, and
the documents are attached with `orun spec push`.

**Done when**
- the documents and `tasks/KP-1.TaskContract.yaml` are on `main`
- the epic `keeper-core` shows seven milestones in Orunbase
- `KP-1` reads done

## KP1 — the app, pages and the block editor

New worker `apps/pages-worker` with the `pages` context: migrations for
`kp_pages`, `kp_page_docs`, `kp_blocks`, `kp_page_versions`, `kp_files`,
`kp_favorites`, `kp_recents`; the page, doc and file routes; the facade in
`api-edge`; wire types in `packages/contracts` and `packages/sdk`. An R2 bucket
per environment. In `web-console-next`: the baseline's screens are deleted and the Keeper app
is built in their place (`design.md` §5): sign-in by email code, first run, home,
the sidebar with the page tree, the page screen with BlockNote and autosave
through `POST …/doc`, settings with members, favourites, recents, trash.
Solo mode goes off first, so a workspace has members.

The first task turns the KP-A spike into the merge function with a test in
the Workers runtime: build a Yjs document from blocks, apply two concurrent
updates, read the blocks back.

Tasks: KP-2 solo mode off · KP-3 pages-worker with documents and the merge ·
KP-4 edge routes and SDK · KP-5 the new app frame (sign-in, home, sidebar,
settings, members) · invitations a person can accept · KP-6 the editor and autosave · KP-7 files and images ·
KP-8 close-out and the parity rows.

**Done when**
- a new person signs up on prod in the Keeper UI, lands on Home in their own workspace, signs out and back in
- no baseline console screen is reachable, and an invited member can join the workspace
- on prod a member creates a page three levels deep, reorders it by drag, and finds the order kept after reload
- every block type in `design.md` §5 can be made from the slash menu and survives reload
- two tabs that both edit a page and both save end with both edits (the merge, without the live room)
- a dropped image uploads to R2 and renders from a signed URL
- a trashed page leaves the tree with its children and returns on restore
- the migrations are applied on stage and prod, and the worker's test lane is green

## KP2 — the MCP server

New worker `apps/mcp-worker`: the MCP endpoint, the OAuth provider (dynamic
registration, PKCE, the consent screen served by the console), bearer tokens,
and the ten KP2 tools. `kp_agent_connections` and its routes in `pages-worker`.
Markdown ↔ blocks conversion as a package (`packages/blocks`) used by the tools
now and by import and export in KP6. Settings → Agents in the console.

**Done when**
- adding the prod MCP URL in Claude opens the Keeper consent screen and returns connected
- from Claude: "make a page called Trip plan under Projects with a packing checklist" produces that page, with to-do blocks, in the member's sidebar
- `get_page` returns Markdown with block ids, and `update_block` on one id changes only that block
- a read connection is refused on every write tool; a connection confined to one page cannot list or read outside it
- each agent write is a version named for the connection, and revoking the connection makes its next call fail
- a tool manifest test pins the tool names and schemas

## KP3 — live collaboration, history and comments

New worker `apps/sync-worker` with the `PageRoom` Durable Object. The editor
moves from HTTP autosave to the room, keeping HTTP as the fallback when the
socket cannot open. Versions list and restore. `kp_comments`, the comment
margin, mentions of people and pages, and inbox entries through the baseline's
notifications. MCP writes route through an open room. Five more tools.

**Done when**
- two browsers on one page show each other's named cursors, and text typed in one appears in the other within a second
- with the socket blocked, editing still saves over HTTP
- an agent's `append_blocks` appears in an open page without a reload, with the agent in the presence bar
- a member opens history, previews an earlier version and restores it; the restore is itself a version
- a comment on a block notifies the mentioned member in the inbox and by email, and can be resolved
- a room with no sockets holds no memory (hibernation verified in the worker's logs)

## KP4 — databases

`kp_db_properties`, `kp_row_values`, `kp_db_views` and their routes; the query
route that turns a view's filters and sorts into indexed SQL over the typed
columns. In the console: the view bar, the four views, the property editor,
the row page with properties on top, the inline database block. Five tools.

**Done when**
- a member creates a database, adds properties of every type in `design.md` §1, and edits cells inline
- the same rows show as a table, a board grouped by a status property with drag between columns, a list, and a calendar by a date property
- a view keeps its own filter, sort and visible properties, and a filter with two conditions returns the right rows
- a row opens as a page with a body, comments and history
- a database of 5,000 rows opens its table view in under a second on prod
- from Claude: "what is overdue in Tasks?" answers from `query_database`, and "add a task due Friday" creates the row

## KP5 — sharing and search

`kp_page_grants` with inheritance down the tree; the effective-grant check
replaces the workspace-role check on every page route, the room, and every MCP
tool. Guests: an invited email that can open only what was shared. Public
links and the public page route. FTS5 index maintained by the merge; the
search route and quick find; `kp_links` and the backlinks list.

**Done when**
- the Share dialog can invite a member or an outside email as view, comment or edit, and shows who has access and why
- a guest who opens the workspace sees only the shared page and its children, in the app and through an MCP connection they create
- a page restricted to two members is absent from another member's tree, search results and MCP `list_pages`
- a published page opens signed out at `/s/<slug>`; turning the link off returns 404
- search finds a word typed a moment ago in any readable page, and never returns a page the caller cannot read
- a page's backlinks list every page that mentions it

## KP6 — import, export and the open-source release

Import jobs: a Notion export zip (Markdown and CSV) and a folder of Markdown,
keeping the page tree, images, and databases as tables. Export a page or a
subtree to Markdown or HTML. Templates: any page can be marked a template and
offered on New. Then the release: licence, contributor guide, a self-host guide
built on `orun baseline`, a secrets scan, and the repository made public.

**Done when**
- a 50-page Notion export with nested pages, images and one database imports with its tree and content intact
- a page exported to Markdown and re-imported is the same page
- New → From template copies a template page with its sub-pages
- `LICENSE`, `CONTRIBUTING.md` and `docs/self-host.md` are on `main`, and a clean account following the guide reaches a working stage
- a secrets scan of the full history is clean, and the repository is public
- `epic.yaml` reads `state: completed` and the README reads Shipped

## Sequencing note

KP1 fixes the storage shape everything else stands on, which is why the Yjs
spike is its first task rather than KP3's. KP2 needs only KP1, and comes
second on purpose: from then on each milestone's tools are written with its
routes, and the MCP path gets used daily while the product is small. KP3 moves
the merge behind a room without changing what is stored. KP4 needs KP1 and
benefits from KP3 (rows get comments and history free). KP5 touches every read
path, so it lands after the read paths exist, and before KP6 makes the code
public. Nothing is gated on an outside provider. KP3 and KP4 could run in
parallel if two people were building; with one, the order above is the demo
order.
