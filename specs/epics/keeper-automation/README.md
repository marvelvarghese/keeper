# Epic: keeper-automation (KU)

**Keeper can be driven by a person in the browser or an agent over MCP, and by
nothing else: the baseline's org API keys, outbound webhooks and GitHub
integration all still run, but the Keeper UI removed their screens (KP-R),
there is no documented API, and nothing happens when a database changes. This
epic makes Keeper programmable: a documented REST API over the edge routes
that already exist, API keys and webhooks back in Settings in Keeper's look,
database automations, a Slack and a GitHub integration, and a web clipper.
The idea that keeps it cheap is reuse: the API is the edge as it stands plus
two content routes; webhooks are the baseline's webhooks worker, which already
fans out every audited event; automations reuse keeper-blocks' action
vocabulary and its per-workspace scheduler.**

This is for the team that wants Keeper to fit into the rest of its tools: a
script that files a page per support ticket, a Zapier-style hook on new rows,
"when Status is Done, stamp the date and tell the assignee", a Slack ping when
a request lands in a database, GitHub pull requests tracked in a roadmap
database, and one click to save an article for later.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KU** (KU1–KU3) |
| Owner(s) | `apps/pages-worker` (content routes, automations, the run queue) · `apps/api-edge` (the API's door and docs route) · `apps/identity-worker` (keys, the clipper's delegated session) · `apps/webhooks-worker` (unchanged, now with a screen) · `apps/integrations-worker` (GitHub) · `apps/web-clipper` (the extension) · `packages/contracts` + `packages/sdk` · `apps/web-console-next` |
| Builds on | keeper-core KP1 as built · keeper-mcp (KM): `packages/blocks` (Markdown ↔ blocks) · keeper-databases (KD): row values and their routes · keeper-blocks (KB): the `Action` union and the `WorkspaceScheduler` · keeper-sharing (KS): access for service principals · keeper-collab (KC): the inbox · the baseline's identity API keys, webhooks worker and integrations worker |
| Changes | Adds two content routes, three tables, an OpenAPI document, three Settings sections, a Slack action, a GitHub row link, and a browser extension. The baseline's webhook and API-key routes are reused unchanged. |
| Decisions locked | (1) The public API is `/v1` as the edge serves it today, documented in one OpenAPI file that a test keeps in step with the facades. (2) API keys are the baseline's service-principal keys at a workspace role, optionally scoped to one teamspace; a key is a principal in keeper-sharing's grants. (3) Automations are evaluated in the request that changes a row, queued in D1 in the same batch, and run by the workspace scheduler with retries; they run with their author's current permissions and never trigger other automations. (4) Slack first, as an action that posts through a Slack incoming-webhook URL; GitHub second, reusing the integrations worker's GitHub App. (5) The web clipper signs in through the app and holds a session of its own, never an API key. |
| Gate | KU-1 is visible to developers (docs, content routes); KU-2 is the first screen. |
| Shipped as | |

## Read order

1. `design.md` — the API and its docs, keys, webhooks, automations, integrations, the clipper
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KU1 — the public API and webhooks | content routes, OpenAPI and guide, Settings → API keys, Settings → Webhooks, the event catalogue | a documented curl creates a page; a webhook receives a signed event and replays |
| KU2 — database automations | `kp_automations`, `kp_automation_runs`, trigger evaluation, the run queue, the automation editor and run log | Status → Done stamps a date and notifies; failures retry and show |
| KU3 — integrations and the web clipper | Slack action, GitHub PR links in rows, the clipper extension | Slack gets a message; a PR's state shows in a row; an article lands as a page |
