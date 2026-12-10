# Epic: keeper-release (KR)

**Keeper runs on prod, but nobody can sign in there: no email can be
delivered (`EMAIL_FROM_ADDRESS` is the `example.com` placeholder) and no
OAuth client secret is set. The first build, `notepool`, still has a public
identity worker. There is no way in from Notion and no way out, and the
repository is private with no licence. This epic makes Keeper something a
stranger can use and run: prod sign-in and a custom domain (both need the
owner), import from Notion and Markdown as resumable jobs, export to
Markdown and HTML, templates, and the open-source release. The idea that
keeps import honest is that it writes nothing special: every imported page
goes through the same `mergeUpdate` and the same database routes a person
uses, driven one small step at a time by a Durable Object alarm, so a
50-page or a 5,000-page export is the same code.**

Three of its tasks are the owner's to finish: they need a domain, OAuth
credentials, deletion of another build, a licence decision, a name decision
and the choice to publish. Each says exactly what the owner must provide.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KR** (KR1–KR3) |
| Owner(s) | `apps/identity-worker` + `apps/notifications-worker` (sign-in config) · `infra/terraform/cloudflare-domain` (the domain) · `apps/pages-worker` (import jobs, export, templates) · `apps/api-edge`, `packages/contracts`, `packages/sdk` (the wire) · `apps/web-console-next` (Settings → Import, export, templates) · `apps/mcp-worker` (two tools) · repository root (licence, guides) · the owner (credentials, domain, deletions, decisions) |
| Builds on | keeper-core KP1 as built; `keeper-files` (R2 for uploads and images); `keeper-mcp` (KM: `packages/blocks` Markdown ↔ blocks, MCP worker); `keeper-databases` (KD: databases for CSV import); `keeper-sharing` (KS: `blocksToHtml`, and its review must pass before the repository is public) |
| Changes | Sets prod sign-in config and the domain; adds import job and template tables, a Durable Object class in pages-worker, import, export and template routes and screens, two MCP tools, and the licence and contributor docs. |
| Decisions locked | (1) Import writes through `mergeUpdate` and the database routes' repository, never raw rows. (2) An import is a job advanced by a Durable Object alarm in small steps, reading the zip from R2 by range. (3) Export uses `packages/blocks` for Markdown and keeper-sharing's `blocksToHtml` for HTML; nothing renders on a DOM. (4) Anything destructive, costly, or public is the owner's act; tasks that need it are done when the owner has done it. |
| Gate | KR1 needs the owner before it can start. KR2 is user-visible. KR3 ends private development. |
| Shipped as | |

## Read order

1. `design.md` — sign-in and the domain, import jobs, export, templates, the release
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong, and the owner's open calls
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KR1 — prod sign-in and the leftovers | sending domain or Google OAuth on prod, the custom domain, notepool deleted | a stranger signs in on prod; notepool URLs answer 404 |
| KR2 — import, export and templates | import jobs (Markdown, Notion), export, templates, two MCP tools | a 50-page Notion export imports; a Markdown round trip is lossless |
| KR3 — the open-source release | AGPL-3.0, CONTRIBUTING, self-host guide, secrets scan, the name, public | the repository is public and a stranger reaches a working stage |
