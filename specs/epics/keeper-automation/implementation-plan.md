# keeper-automation — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KU-n-<slug>` branch with the `Orun-Task: KU-n` trailer, created in
Orunbase with its contract first (`docs/keeper/STATE.md` §5). A milestone is ✅
when its "done when" list is true on stage, recorded in
`IMPLEMENTATION-STATUS.md`. Tasks that touch keys, sessions or outbound calls
(KU-2, KU-6, KU-8) get an independent review before merge.

## KU1 — the public API and webhooks

The content routes and the docs first, because the screens link to the docs
and the clipper uses the routes. Then the API keys screen (with keys as
grant principals), then the webhooks screen and the event catalogue. The
baseline's routes for keys and webhooks are reused unchanged.

**Done when**
- `GET …/content?format=markdown` and `POST …/content` work on stage, and a page created with Markdown content reads back the same
- `docs/api/openapi.yaml`, `docs/api/README.md` and `docs/api/events.md` are on main, and the coverage test runs in the api-edge lane
- `GET /v1/openapi.json` answers signed out on stage
- an admin creates a Read and write key in Settings; the docs' curl example creates a page with it; revoking it stops the next call within 30 s
- a restricted page shared with a key is readable by it, and one not shared is a 404
- a webhook endpoint added in Settings receives a signed `page.created` within a minute, verifies with `packages/webhook-verifier`, and replays

**Tasks**
- KU-1: content routes, the OpenAPI document, the guide and the coverage test
- KU-2: Settings → API keys, and keys as keeper-sharing principals
- KU-3: Settings → Webhooks and the event catalogue

## KU2 — database automations

**Done when**
- a row change and the runs it triggers commit in one batch, proven by a worker test that fails the batch
- on stage "when Status becomes Done, set Completed on to today and notify Assignee" works on a task database
- an automation's own writes trigger no automation, by test
- a failing action retries at 1, 5 and 30 minutes, then shows failed with its error in the run log, with Retry
- an automation whose author left the workspace is skipped and disabled with the reason shown

**Tasks**
- KU-4: the automation engine (tables, matching in the write, the run queue on the workspace scheduler, actions)
- KU-5: the automation editor and run log in the database view bar

## KU3 — integrations and the web clipper

**Done when**
- a Slack destination added by URL posts a test message; an automation posts to it when a row is added
- a GitHub PR URL in a row shows its title and state and changes to merged when the PR merges, on stage with a test repository
- the clipper built from `apps/web-clipper` saves an article as a Markdown page under a chosen parent, in Chrome and Firefox
- My account → Connected apps lists the clipper's session and Revoke ends it
- parity row 43 is verified on prod and ticked in parity-check.md

**Tasks**
- KU-6: Slack destinations and the Slack action
- KU-7: GitHub pull requests in database rows
- KU-8: the web clipper and delegated sessions

## Sequencing note

KU1 needs keeper-mcp (KM) for `packages/blocks` and keeper-sharing (KS) for
key grants; it does not need any later epic and could run any time after KS.
KU2 needs keeper-databases (KD) and keeper-blocks (KB-6's `Action` union,
KB-7's `WorkspaceScheduler`), and keeper-collab (KC) for the inbox the notify
action writes to. KU-7 waits for the owner to register a GitHub App for
Keeper (KU-F); KU-8's store listing waits for the owner (KU-G), the code does
not. If keeper-teams (KT) has landed, KU-2 offers teamspace-scoped keys;
otherwise that option appears when KT lands.
