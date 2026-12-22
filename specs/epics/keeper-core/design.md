# keeper-core — design

## 0. What the references taught us

| | Notion | AFFiNE | AppFlowy | Keeper |
|---|---|---|---|---|
| Client | web, Electron, native phone | web + Electron (React, Lit) | Flutter + Rust on every platform | web (Next.js) |
| Editor | proprietary blocks | BlockSuite | own Flutter editor | BlockNote (ProseMirror) |
| Sync | server-side operations | Yjs (y-octo), local-first | Yjs (yrs), local-first | Yjs, server-held |
| Server | proprietary | NestJS, Postgres, Redis | Rust, Postgres, GoTrue | Cloudflare Workers, D1, Durable Objects, R2 |
| Databases | six views, formulas, relations | table, kanban | grid, board, calendar | table, board, list, calendar |
| Whiteboard | no | yes (edgeless mode) | no | no |
| Agents | hosted MCP server | MCP server for a workspace | AI inside the app | MCP is a first-class door |
| Licence | closed | MIT, with enterprise parts | AGPL-3.0 | AGPL-3.0 |

Three things to carry over. From Notion: everything is a page, a database row
is a page, and the slash menu is how you make things. From AFFiNE and AppFlowy:
the document is a CRDT, so concurrent edits merge instead of locking. From
neither: both spent most of their effort on offline-first desktop apps, which
is why their collaboration and sharing lag Notion's. Keeper does the reverse:
the server holds the document, collaboration and sharing come early, offline
waits for a later epic.

Neither codebase is used. AppFlowy's client is Flutter and its server is Rust
on Postgres. AFFiNE's server is NestJS on Postgres and Redis. Neither runs on
Workers, and porting either is larger than building on cirrus.

## 1. The resource

Reused from the baseline: users and sessions (identity), the workspace as the
baseline organization with members, roles and invites (membership), in-app and
email notifications, audit events, outbound webhooks, the policy engine. New:
everything below, in D1, owned by `apps/pages-worker` under the bounded context
`pages`. Table prefix `kp_`.

```
kp_pages                      one row per page, database or database row
  id            text        a UUID, shown as pg_<32 hex>; every id below follows this baseline rule
  org_id        text        the owning workspace
  parent_id     text        pg_… or null for a top-level page
  kind          text        page | database | row
  database_id   text        pg_… when kind = row
  title         text
  icon          text        emoji or file_…
  cover         text        file_… or null
  position      text        fractional index among siblings
  created_by    text        usr_… or agc_…
  updated_by    text        usr_… or agc_…
  created_at    text        ISO-8601, as everywhere in the baseline
  updated_at    text
  trashed_at    text        null unless in the trash
  trashed_root  text        the page whose trashing took this one along

kp_page_docs                  the source of truth for a page's content
  page_id       text        pg_…
  state_b64     text        the Yjs document, base64; up to 1 MB encoded
  seq           integer     bumps on every merge
  updated_at    text

kp_blocks                     a projection of kp_page_docs, rebuilt on merge
  id            text        the block's id inside the document
  page_id       text
  org_id        text
  parent_id     text        the enclosing block, or null
  position      integer
  type          text        paragraph | heading | bulletListItem | checkListItem | …
  props         text        JSON
  text          text        plain text, for search and for agents
kp_blocks_fts                 FTS5 over kp_pages.title and kp_blocks.text      (KP5)

kp_page_versions              a restorable snapshot
  id            text        ver_…
  page_id       text
  actor         text        usr_… or agc_…
  reason        text        autosave | agent | restore | manual
  state_b64     text        the encoded document at that moment
  created_at    text

kp_files                      an upload
  id            text        file_…
  org_id, page_id, r2_key, mime, size, created_by, created_at

kp_agent_connections          one MCP client's grant                           (KP2)
  id            text        agc_…
  org_id        text
  user_id       text        the member who connected it; the ceiling on what it may do
  name          text        what the client called itself
  access        text        read | write
  root_page_id  text        null = the whole workspace, else that page and below
  via           text        oauth | token
  last_used_at, revoked_at, created_at

kp_comments                                                                      (KP3)
  id            text        cmt_…
  page_id, block_id, thread_id, author, body, resolved_at, created_at

kp_db_properties                                                                 (KP4)
  id            text        prop_…
  database_id   text
  name          text
  type          text        text | number | select | multi_select | status | date | person | checkbox | url | email | phone | files | created_time | created_by | last_edited_time
  config        text        JSON: options, number format
  position      text
kp_row_values                                                                    (KP4)
  page_id       text        the row
  property_id   text
  value         text        JSON
  sort_text     text        typed copies so a filter or sort is an indexed query
  sort_num      real
kp_db_views                                                                      (KP4)
  id            text        view_…
  database_id   text
  name          text
  type          text        table | board | list | calendar
  config        text        JSON: filters, sorts, group by, visible properties

kp_page_grants                                                                   (KP5)
  id            text        grt_…
  page_id       text
  principal     text        usr_… | an email not yet signed up | workspace | public
  role          text        view | comment | edit | full
kp_public_links                                                                  (KP5)
  page_id, slug, indexable, created_at
kp_links                      who links to whom, for backlinks                  (KP5)
  source_page_id, block_id, target_page_id

kp_favorites, kp_recents      per member
```

Three rules hold the model together.

**The document is the source.** `kp_page_docs.state` is the page. `kp_blocks`
is rebuilt from it inside the same merge, so a reader of `kp_blocks` (search,
MCP `get_page`, Markdown export) is never ahead of or behind the document by
more than one merge.

**One merge function.** `mergeUpdate(pageId, update, actor)` loads the
document, applies a Yjs update, writes the document and the projection, and
writes a version when the actor is an agent or ten minutes have passed. The
browser calls it over HTTP in KP1 and through the room in KP3. MCP tools build
their update on the server from the same document and call the same function.
Nothing else writes page content.

**A row is a page.** A database is a page of kind `database`; its rows are
child pages of kind `row`. A row has a document like any page (its body) plus
values in `kp_row_values`. So comments, history, sharing, search and every MCP
page tool work on rows with no extra code.

## 2. The API

All routes live in `apps/pages-worker` behind the edge facade, in the
baseline's `{ data, meta }` envelope with cursor pagination. Authorization is
the workspace role from membership until KP5, then the page's effective grant.

```
# KP1 pages
POST   /v1/organizations/{org}/pages                      { parentId?, title?, kind? }
GET    /v1/organizations/{org}/pages?parent={id|root}     children, in order
GET    /v1/organizations/{org}/pages/{id}                 page + breadcrumb
PATCH  /v1/organizations/{org}/pages/{id}                 { title?, icon?, cover?, parentId?, position? }
DELETE /v1/organizations/{org}/pages/{id}                 to trash, with its subtree
POST   /v1/organizations/{org}/pages/{id}/restore
DELETE /v1/organizations/{org}/pages/{id}?permanent=1     owners and admins
GET    /v1/organizations/{org}/pages/{id}/doc             the encoded document + seq
POST   /v1/organizations/{org}/pages/{id}/doc             { update } → { seq }   the merge
GET    /v1/organizations/{org}/pages/{id}/blocks          the projection
POST   /v1/organizations/{org}/files                      → signed upload; GET /files/{id}
PUT/DELETE /v1/organizations/{org}/favorites/{pageId} · GET /favorites · GET /recents · GET /trash

# KP2 agent connections
GET    /v1/organizations/{org}/agent-connections
POST   /v1/organizations/{org}/agent-connections          { name, access, rootPageId? } → the token, shown once
DELETE /v1/organizations/{org}/agent-connections/{id}

# KP3
GET    /v1/organizations/{org}/pages/{id}/room            WebSocket upgrade, forwarded to sync-worker
GET    /v1/organizations/{org}/pages/{id}/versions · POST …/versions/{ver}/restore
GET/POST /v1/organizations/{org}/pages/{id}/comments · PATCH/DELETE …/comments/{cmt}

# KP4 databases
GET/POST   /v1/organizations/{org}/databases/{id}/properties · PATCH/DELETE …/{prop}
GET/POST   /v1/organizations/{org}/databases/{id}/views · PATCH/DELETE …/{view}
POST       /v1/organizations/{org}/databases/{id}/query   { viewId? | filter?, sorts?, cursor? }
POST       /v1/organizations/{org}/databases/{id}/rows    { values, parentBlock? }
PATCH      /v1/organizations/{org}/pages/{rowId}/values   { [propertyId]: value }

# KP5
GET/PUT/DELETE /v1/organizations/{org}/pages/{id}/grants
PUT/DELETE     /v1/organizations/{org}/pages/{id}/public-link
GET            /v1/public/pages/{slug}                    no session
GET            /v1/organizations/{org}/search?q=          pages and blocks the caller may read
GET            /v1/organizations/{org}/pages/{id}/backlinks

# KP6
POST   /v1/organizations/{org}/imports                    a zip in R2 → a job; GET /imports/{id}
GET    /v1/organizations/{org}/pages/{id}/export?format=markdown|html
```

Errors use the baseline's codes plus `page_not_found`, `page_in_trash`,
`doc_too_large` (over 5 MB encoded). There is no conflict error: a merge
cannot conflict.

## 3. The live room (`apps/sync-worker`, KP3)

One Durable Object per page, named by page id, using WebSocket hibernation. It
holds the document in memory while anyone is connected, speaks the Yjs sync
protocol and awareness (cursors, names, colours), and calls `mergeUpdate` on a
two-second debounce and when the last socket closes. An MCP write while a room
is open goes to the room over a service binding, so people in the page see the
agent's text arrive like a collaborator's. The agent shows in the presence bar
under its connection name while it writes.

## 4. The MCP server (`apps/mcp-worker`, KP2)

Streamable HTTP at `/mcp` on the edge, the only public Worker, which forwards
to `mcp-worker`. Built on `@modelcontextprotocol/sdk`.

**Getting in.** OAuth 2.1 with dynamic client registration and PKCE: the client
opens the Keeper sign-in, the member picks a workspace, read or write, and
optionally one page to confine the agent to. That creates an
`kp_agent_connections` row. For clients without OAuth, the same row can be made
in Settings → Agents as a bearer token. A connection never exceeds the member
who made it, and dies with their membership.

**Tools.** Named for what a person would say, results in Markdown with block
ids so a follow-up can aim at one block.

| Milestone | Tools |
|---|---|
| KP2 | `whoami` · `search` (titles, until KP5 adds text) · `list_pages` · `get_page` · `create_page` · `append_blocks` · `update_block` · `delete_block` · `move_page` · `trash_page` |
| KP3 | `list_versions` · `restore_version` · `list_comments` · `add_comment` · `resolve_comment` |
| KP4 | `get_database` · `query_database` · `create_row` · `update_row` · `add_property` |
| KP5 | `search` gains full text · `get_backlinks` · `share_page` (write connections of a member with full access) |
| KP6 | `export_page` · `create_from_template` |

Content goes in as Markdown or as blocks; the server converts to a Yjs update
against the current document. Every write tool takes an idempotency key.
Write results carry the page URL. Content read from a page is returned inside
a marked data envelope, because a page can contain text written to steer an
agent (risk KP-P).

**Resources.** `keeper://page/{id}` (Markdown) and
`keeper://database/{id}/schema`, so a client can attach a page as context.

## 5. The app (`apps/web-console-next`, rebuilt)

The baseline console's screens are removed. The component, its build and its
deploy stay; what it serves is replaced by one app in Notion's layout under
Keeper's own name and mark. Nothing of the baseline's admin look survives.

- **Sign in** `/login`. One centred column: the Keeper mark, a heading, an
  email field and Continue, then a six-digit code from the email, as Notion
  does it. The identity worker has no passwords, so there is no sign-up form
  and no reset: a new email makes a new account. OAuth buttons show for the
  providers that are configured. `/invite/[token]` accepts an invitation.
  Signed-out visitors to any app route land on `/login` and return to where
  they were going.
- **First run.** A new account already has a workspace (KP-2). One screen asks
  what to call it, skippable, then Home.
- **Home** `/[workspace]/home`, the dashboard. A greeting, Recently visited as
  a row of page cards, Favourites, and a New page button. KP4 adds "My tasks"
  from databases; KP6 adds templates.
- **Sidebar.** Workspace switcher (workspaces, create one, sign out), Search,
  Home, Inbox (KP3), Favourites, the page tree with drag to reorder and
  re-parent and a + on hover, Trash, Settings, Invite members. Collapsible; a
  drawer on a phone.
- **Page** `/[workspace]/[pageId]`. Icon, cover, title, then the editor. Slash
  menu, drag handle, block menu (turn into, colour, duplicate, delete), Markdown
  shortcuts, paste from Markdown and HTML. Blocks in KP1: text, three headings,
  bulleted, numbered and to-do lists, toggle, quote, callout, divider, code with
  highlighting, table, image, file, bookmark, sub-page link. Top bar: breadcrumb,
  presence (KP3), Share (KP5), history (KP3), favourite, the more menu.
- **Settings**, a modal over the app as in Notion: My account (name, light
  or dark, sign out everywhere), Workspace (name, icon), Members (list, roles, invite by email,
  remove), Agents (KP2), Import (KP6).
- **Trash.** A popover from the sidebar: search, restore, delete for good.
- **Database** (KP4). The page frame with a view bar: tabs per view, filter,
  sort, group, properties, New. A row opens from the right as a page with its
  properties above the body. A database can also sit inline in a page.
- **Quick find** (cmd-K). Recent pages until KP5, then full-text results.
- **Public page** `/s/[slug]` (KP5). Read-only render, no sidebar.

Gone with the baseline UI: projects, environments, API keys, webhooks,
integrations, usage and billing screens. Their workers stay deployed and
reachable through the edge; they have no screen in Keeper.

The look is Notion's calm, not Notion's brand: white page, a warm grey
sidebar, near-black text, one content column, system type, no cards around
text, chrome that fades until hovered, an 8-point grid. Light and dark. No
helper paragraphs: a screen explains itself or is redesigned.

## 6. The parity map

| Notion feature | Where |
|---|---|
| Nested pages, sidebar, favourites, trash, icons, covers | KP1 |
| Text blocks, lists, to-dos, toggles, callouts, code, tables, images, files, bookmarks | KP1 |
| Slash menu, drag and drop, Markdown shortcuts | KP1 |
| MCP server | KP2 |
| Real-time co-editing, cursors | KP3 |
| Page history and restore | KP3 |
| Comments, mentions, inbox | KP3 |
| Databases: table, board, list, calendar; filters, sorts, groups; 15 property types | KP4 |
| Share with people, guests, permission levels | KP5 |
| Publish to web | KP5 |
| Full-text search, backlinks, page mentions | KP5 |
| Import from Notion and Markdown; export Markdown and HTML | KP6 |
| Templates | KP6 |
| Relations, rollups, formulas, timeline and gallery views, forms, charts | later epic `keeper-databases` |
| Synced blocks, columns, equations, embeds, table of contents, buttons | later epic `keeper-blocks` |
| Offline, desktop app, phone apps | later epic `keeper-offline` |
| Teamspaces, groups, SAML, SCIM, audit log screen | later epic `keeper-teams` (teamspaces map to the baseline's projects) |
| Automations, public REST API, integrations, web clipper | later epic `keeper-automation` (webhooks come free from the baseline) |
| Notion AI (write, summarise, Q&A) | keeper-chat (KH); your own agent over MCP stays |
| Notion Calendar, Mail, Sites with custom domains | not planned |
| Whiteboard (AFFiNE's edgeless mode) | not planned |

## 7. Events, secrets and integrations

Audit events through the baseline's events worker: `page.created`,
`page.updated` (debounced to one per page per minute), `page.trashed`,
`page.restored`, `page.shared`, `page.published`, `comment.created`,
`agent.connected`, `agent.revoked`, `database.row.created`. Each carries the
actor, so an agent's actions are told apart from its member's. The baseline's
webhooks deliver the same events outward with no new code.

New Cloudflare resources: one R2 bucket per environment for files, applied by
a Terraform root with a brokered `r2-data` token; one Durable Object namespace
in `sync-worker`; one KV namespace for OAuth state in `mcp-worker`. No
third-party provider. The baseline's notifications are email only, so the
inbox (KP3) is a table and a route of Keeper's own.

## 8. Out of scope

Everything in §6 marked later or not planned. Also: billing plans and limits
(the baseline's billing stays switched off), end-to-end encryption, an editor
for phones beyond a usable responsive web page, and migrating content from
AFFiNE or AppFlowy.
