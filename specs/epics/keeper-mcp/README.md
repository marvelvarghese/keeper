# Epic: keeper-mcp (KM)

**Keeper promised that agents read and write the same workspace with the same
permissions as people, and today nothing outside the browser can touch a page.
This epic builds the agent door: an MCP server reached at `/mcp` on the edge,
the only public Worker, forwarding to a new `apps/mcp-worker`. An agent
connection is a row that names its member, read or write, and optionally one
page tree; `pages-worker` enforces that scope on every call, not the MCP code,
and writes every agent edit as a version named for the connection. Content
crosses as Markdown, converted on the server without a DOM, and the tools
build Yjs updates through the same `mergeUpdate` a person's typing goes
through, so an agent never overwrites a person.**

When this ships a member can paste one URL into Claude (or any MCP client),
sign in, pick a workspace, read or write, and optionally one page, and then
ask the agent to find, read, create, edit, move and trash pages. A client
without OAuth gets a token from Settings → Agents. Every agent edit is in the
page's history under the connection's name and can be undone by restoring the
version just before it; revoking the connection stops its next call.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KM** (KM1–KM3) |
| Owner(s) | `apps/mcp-worker` (the MCP server and OAuth, new) · `apps/pages-worker` (agent connections, scope enforcement, block-level writes) · `packages/blocks` (Markdown ↔ blocks on mdast) · `apps/api-edge` (`/mcp`, OAuth paths) · `packages/contracts` + `packages/sdk` · `apps/web-console-next` (Settings → Agents, the consent screen) |
| Builds on | keeper-core KP1 as built; keeper-files (KF) for `packages/blocks` and Keeper's server schema |
| Changes | Adds `mcp-worker`, a KV namespace for OAuth, migration `kp_agent_connections`, block-level and search routes in `pages-worker`, and an agent actor that every `pages-worker` route honours. |
| Decisions locked | (1) MCP is a path on api-edge, not a second public Worker. (2) `pages-worker` stays the only writer of page content; `mcp-worker` calls it over a service binding and never bundles `merge.ts`. (3) Scope and confinement are enforced in `pages-worker`. (4) Bearer tokens land before OAuth. (5) OAuth is `@cloudflare/workers-oauth-provider` inside `mcp-worker`; the consent screen is the app, signed in with the existing session. (6) Agent tokens are never user sessions: they do not resolve at the edge's `resolveActor`. |
| Gate | KM1 is visible as Settings → Agents. KM2 is the first agent-visible change (stage only). KM3 exposes it on prod after an independent security review. |
| Shipped as | |

## Read order

1. `design.md` — the connection, the request path, scope enforcement, the routes, the tools, OAuth, the screens
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KM1 — agent connections | `kp_agent_connections`, tokens, the agent actor in `pages-worker`, block-level writes, title search, Settings → Agents | a token confined to one page is refused outside it, and its writes are versions under its name |
| KM2 — the tools, over a token | Markdown ↔ blocks, `mcp-worker` with ten tools, `/mcp` on the stage edge | Claude Code with a token builds a page the member watches appear |
| KM3 — OAuth, reviewed, on prod | OAuth 2.1 with registration and PKCE, the consent screen, an independent review, prod | Claude connects to prod by URL alone; rows 15–17 verified |
