# keeper-automation — design

Baseline rules hold: UUID `TEXT` ids shown as `<prefix>_<32hex>`, ISO `TEXT`
timestamps, re-runnable migration statements (next free number in tens at
landing), no triggers, every query scoped by `org_id`, `{ data, meta }`
envelopes, unauthorized answers 404.

## 1. The public REST API

### 1.1 What it is

The API is `/v1` on `apps/api-edge` exactly as the app already uses it:
bearer auth, the per-family rate limits in `src/rate-limit.ts`, `Idempotency-Key`
replay on unsafe methods (`src/idempotency.ts`), cursor pagination, the
baseline's error envelope. Nothing is forked for "external" callers. What is
missing is (a) a way to read and write page content that is not a base64 Yjs
update, and (b) documentation.

**Content routes** (pages-worker; patterns added to `ROUTES` in
`apps/api-edge/src/pages-facade.ts`):

```
GET    /v1/organizations/{org}/pages/{id}/content?format=markdown
       → { markdown, seq }            from the projection, through packages/blocks (KM's converter)
POST   /v1/organizations/{org}/pages/{id}/content
       { markdown, after?: blockId }  → { seq, blockIds }     appended with appendBlocksUpdate through mergeUpdate
POST   /v1/organizations/{org}/pages
       gains content?: { markdown }   the page is seeded, then the content appended, in one request
```

A write through these routes is an `agent`-reason version when the actor is
not a person (`mergeUpdate` already treats any `subjectType` other than
`user` as an agent), so an API script's edits are restorable like an MCP
agent's. If keeper-mcp (KM) has already put a Markdown-append path in
pages-worker for its tools, KU-1 exposes that path rather than adding a second.
Replacing a page's content wholesale is not offered: it would clobber anyone
typing (the reason `appendBlocksUpdate` exists).

**The documented surface.** `docs/api/openapi.yaml` (OpenAPI 3.1, written by
hand from `packages/contracts` types) covers: pages (tree, content, trash,
restore, favourites), databases (properties, views, query, rows, values),
search, comments, files, members (read), webhooks, and `whoami`
(`GET /v1/auth/session`). Not documented as public: auth flows, billing,
metering, config, projects and environments, integrations internals,
document (`/doc`) and room routes; they work but carry no stability promise.
`docs/api/README.md` covers authentication, keys, pagination, errors, rate
limits, idempotency, versioning ("additive changes only within /v1"), and
verifying webhooks with `packages/webhook-verifier`. `docs/api/events.md` is
the event catalogue (§3).

**Keeping the docs true.** `tests/api-edge/src/openapi-coverage.test.ts` loads
the YAML and asserts that every documented path matches a route pattern in a
facade, and that every route of the pages facade's exported `ROUTES` table is
either documented or on an explicit `UNDOCUMENTED` list with a reason. A route
added without a decision fails the test.

**Served.** The edge answers `GET /v1/openapi.json` (no session, counted as an
anonymous GET in a new `docs` rate family) with the document, converted to JSON at build time by a
script in `apps/api-edge/scripts/` so the Worker bundles no YAML parser. The
app's Settings → API keys links to the guide on GitHub and to that URL.

Rejected: generating the OpenAPI document from the TypeScript types (a
generator and its annotations for a surface of a few dozen routes, and the
types do not carry descriptions or examples); a separate "public API" Worker
(a second path to the same internal Workers, to keep in step forever).

### 1.2 API keys

The baseline has them: `identity_api_keys` and `identity_service_principals`
(`060_identity_api_keys`), routes `GET/POST /v1/organizations/{org}/api-keys`
and `DELETE …/api-keys/{id}` through the org facade to identity-worker
(`src/handlers/api-key-admin.ts`), `CreateApiKeyRequest { label, role, projectId?, expiresAt? }`,
and `client.apiKeys` in the SDK. A key `sk_<64 hex>` resolves at the edge to a
`service_principal` actor (`sp_<hex>`) bound to the key's role in membership.
Solo mode is off, so the routes are reachable. What is missing is the screen
and two rules:

- **Roles offered**: "Read" (`viewer`) and "Read and write" (`builder`). Owner
  and admin keys are not offered from the app (a leaked admin key could change
  members); the route still allows them for scripts that need it.
- **Teamspace scope**: when keeper-teams (KT) has landed, "Limit to a
  teamspace" sets `projectId` and a project-scoped role, so the key reaches
  that teamspace only, through the same access function as people.
- **Sharing**: a key is a principal in keeper-sharing's grants (`sp_…`), so a
  restricted page can be shared with one key ("Connections" in the Share
  dialog, as Notion does for integrations). Workspace-wide pages are reachable
  at the key's role without a grant.

## 2. The app: Settings → API keys and Settings → Webhooks

Two sections added to `SETTINGS_SECTIONS` in
`apps/web-console-next/src/lib/settings-link.ts` (`api`, `webhooks`), shown to
owners and admins (`organization.api_key.list`, `organization.webhook.read`),
in the UI brief's language.

**API keys**: one line per key: label, `sk_1a2b…` prefix in mono, access,
last used (relative), expires; a "…" menu with Revoke (confirm dialog). "New
key" opens a dialog: Label, Access (Read / Read and write), Teamspace (after
KT), Expires (Never, 30, 90, 365 days). After create, the key shows once in a
mono field with Copy and the line "You won't see this key again." Then Done.

**Webhooks**: one line per endpoint: URL (truncated), events count, status
(active, disabled with the reason), last delivery result. "Add endpoint":
URL (https only, the existing validation), event picker grouped by catalogue
area with "All page events" style group toggles, and the signing secret
shown once. Endpoint page: its deliveries (time, event, HTTP status,
attempts), each with Replay; Disable/Enable; Rotate secret (shows the new one
once); Delete. Everything is the existing `client.webhooks` (`listEndpoints`,
`createEndpoint`, `createSubscription`, `listDeliveryAttempts`, `replayDelivery`,
`rotateSecret`, `disableEndpoint`, …) over the webhooks worker's routes.

Webhook delivery is the baseline's: `apps/webhooks-worker`'s minute cron runs
`dispatchNewEvents` over `events_event_log` (≤ 50 events per org per tick),
signs with HMAC-SHA256 over `${timestamp}.${body}`, retries five times with
backoff, and disables an endpoint after five terminal failures. KU changes
none of that.

## 3. The event catalogue

`packages/contracts/src/keeper-events.ts` lists every event type Keeper's
workers append, with a one-line description and its payload fields, used by
the webhook event picker and generated into `docs/api/events.md` by a script.
Today `pages-worker` appends `page.created`, `page.moved`, `page.trashed`,
`page.restored`, `page.purged` (`PageEventType` in
`apps/pages-worker/src/handlers/shared.ts`); the near-term epics add theirs
(comments, sharing, databases, agents). KU adds `database.row.updated` if
keeper-databases did not (payload: `rowId`, `databaseId`, `changedPropertyIds`,
and old and new values for select, status, checkbox, date and person
properties only; text values are not copied into the event log), and
`automation.fired` (§4). A test asserts that every `type` string passed to
`appendEventWithAudit` in `apps/pages-worker/src` appears in the catalogue.

## 4. Database automations

### 4.1 The model

```
kp_automations
  id            text      aut_…
  org_id        text
  database_id   text      pg_… the database it watches
  name          text
  enabled       integer
  trigger       text      JSON, below
  conditions    text      JSON: KD's filter shape, evaluated on the row after the change
  actions       text      JSON: Action[] (≤ 10)
  created_by    text      usr_… the author; the automation runs with this member's current access
  created_at, updated_at
  last_run_at   text
  INDEX (org_id, database_id, enabled)

kp_automation_runs
  id               text   arn_…
  org_id           text
  automation_id    text
  row_id           text   pg_… the row that triggered it
  status           text   queued | running | succeeded | failed | skipped
  attempts         integer
  next_attempt_at  text
  trigger_snapshot text   JSON: the changed properties and their old and new values
  error            text   the last failure, short
  created_at, finished_at
  INDEX (org_id, status, next_attempt_at)
  INDEX (automation_id, created_at DESC)
```

Runs older than 30 days are deleted by the scheduler (§4.3).

**Triggers**: `{ type: "row.created" }` and
`{ type: "property.changed", propertyId, to?: value }` (any change, or a
change to a value: "Status becomes Done", "Assignee is set"). Several
triggers on one automation are an OR.

**Actions**: keeper-blocks' `Action` union (`packages/contracts/src/actions.ts`,
from KB-6) for `add_row` and `set_values` (the latter on the triggering row,
or on rows related through a relation from keeper-databases-plus when it has
landed), plus three automation-only kinds added to the union's automation
variant:

```ts
| { type: "notify"; to: { userIds?: string[]; personPropertyId?: string }; message: string }   // inbox (KC) + email
| { type: "slack"; destinationId: string; message: string }                                     // §5
| { type: "emit_event"; label: string }                                                         // appends automation.fired; webhooks deliver it
```

`message` takes tokens: `{{row.title}}`, `{{row.url}}`, `{{prop:Name}}`,
`{{trigger.old}}`, `{{trigger.new}}`, `{{actor.name}}`. Values in `add_row` and
`set_values` take `@today`, `@now`, `@me` (the author) and `@trigger.actor`.

### 4.2 Evaluation: in the write's request

The handlers that change a row (keeper-databases' row create and values
update, and the button and API paths that call them) call
`matchAutomations(database, before, after, origin)` in
`apps/pages-worker/src/automations/match.ts`. It loads the database's enabled
automations (one indexed query), checks triggers against the before and after
values and the conditions against the after values, and adds one
`kp_automation_runs` row (`queued`) per match to the same `executeBatch` as
the change. So a change and its runs commit together or not at all. Then the
handler pokes the workspace's `WorkspaceScheduler` (keeper-blocks KB-7) in
`ctx.waitUntil` to run now.

**No loops.** A write made by an automation's action carries
`origin: "automation"`, and `matchAutomations` returns nothing for it. An
automation's actions therefore never trigger automations, its own or others'.
Notion's automations behave the same way.

### 4.3 Running: the workspace scheduler

`WorkspaceScheduler` (from KB-7) gains a second duty: on each alarm, after
reminders, it claims up to 25 `queued` runs whose `next_attempt_at` has passed
(an `UPDATE … SET status = 'running' … WHERE status = 'queued'` per run so a
double alarm cannot run one twice), and runs each run's actions in order by
calling pages-worker's own functions in-process (the scheduler class lives in
the pages-worker script), as the author, re-checking the author's access at
run time. If the author has left the workspace or lost access, the run is
`skipped` and the automation is disabled with the reason shown in its editor.
A failing action fails the run; the run retries at 1, 5 and 30 minutes, then
is `failed`. After 20 consecutive failed runs the automation disables itself.
The alarm re-arms for the earliest of the next reminder and the next queued
run.

Rejected: evaluating automations from the event log on the webhooks worker's
cron (a minute of lag, and the event log does not carry the old values that
"becomes Done" needs); Cloudflare Queues (no Queues resource or token scope,
the R2 lesson); running actions inline in the triggering request (a slow Slack
call would slow every edit, and a failure would have nowhere to retry).

### 4.4 Routes

```
GET/POST        /v1/organizations/{org}/databases/{id}/automations
GET/PATCH/DELETE /v1/organizations/{org}/automations/{aut}
GET             /v1/organizations/{org}/automations/{aut}/runs?cursor=
POST            /v1/organizations/{org}/automations/{aut}/runs/{arn}/retry
```

Creating or editing an automation needs edit access to the database; the
author is the caller. Disabled automations keep their runs.

### 4.5 The app

In the database view bar, a ⚡ button (lucide `Zap`) opens a popover listing
the database's automations (name, on/off switch, last run status). "New
automation" opens a dialog in three blocks, each a row of selects in sentence
form: **When** (a row is added / Property changes to value), **If** (KD's
filter builder), **Then** (a list of actions, each a sentence: "Set Completed
on to Today", "Notify Assignee: '{{row.title}} is done'", "Send to Slack
#ops: …"). The run log is a list under the editor: time, row title, status,
the error on failure, Retry. No helper paragraphs.

## 5. Integrations

**Decided: Slack first, then GitHub.** Slack is where a team wants to hear
about changes, and it needs no app review if Keeper posts through an incoming
webhook. GitHub second, because the baseline's integrations worker already
holds a GitHub App connection, a token broker and normalized `scm.*` events,
but linking work to pull requests is a narrower need.

### 5.1 Slack (KU-6)

```
kp_slack_destinations
  id           text   slk_…
  org_id       text
  name         text   what the person calls it, e.g. "#ops"
  url_enc      text   the incoming-webhook URL, AES-GCM with KEEPER_SECRET_KEY; never returned
  created_by, created_at, last_used_at, disabled_at
```

Settings → Integrations → Slack: "Add a channel" takes a name and a Slack
incoming-webhook URL; the URL must be `https://hooks.slack.com/services/…`
(checked by pattern, so the worker never posts to a host a member chose). A
"Send test" button posts one line. The `slack` action posts
`{ text, blocks }` (a section with the message and a link to the row) through
`fetch` from the scheduler, with a 5-second timeout and Slack's 1-per-second
pace per destination. A `404`/`410` from Slack disables the destination with
the reason. New runtime secret `KEEPER_SECRET_KEY` on pages-worker, generated
in `preDeployCommand` if absent (the config-worker pattern).

Rejected for now: a Slack app with "Add to Slack" OAuth and link unfurls
(an app registration, review and a client secret: the owner's call, KU-E).

### 5.2 GitHub (KU-7)

A database row's URL property holding a pull-request URL
(`https://github.com/<owner>/<repo>/pull/<n>`) of a repository the
workspace's GitHub App installation can see is shown as a GitHub chip: the PR
title, number, state (open, draft, merged, closed) and its check summary,
and updated when the PR changes.

```
kp_github_links
  org_id        text
  row_id        text
  property_id   text
  repo          text    owner/name
  number        integer
  title         text
  state         text    open | draft | merged | closed
  checks        text    success | failure | pending | null
  updated_at    text
  PRIMARY KEY (row_id, property_id)
  INDEX (org_id, repo, number)
```

Writing such a URL makes pages-worker ask integrations-worker for the PR
(a new internal route `POST /v1/internal/integrations/github/pull-request`
that uses the existing installation-token code in
`apps/integrations-worker/src/installation-token.ts`), and store the summary.
Updates: integrations-worker's drain already appends `scm.pull_request.opened|updated|merged|closed`
and `scm.check.completed` events; after appending one, it calls pages-worker's
new internal route `POST /v1/internal/pages/github/pull-requests` with the
repo, number, state and title, which updates matching `kp_github_links` and
can trigger automations ("when PR merges, set Status to Done") through a
`property.changed` on a virtual property `github.state`. New service binding
`PAGES_WORKER` on integrations-worker (pages-worker is deployed long before,
so the first-deploy trap in baseline-map §2 does not apply).

The GitHub App itself (app id, private key, webhook secret) is configured
per environment as the baseline's integrations worker expects. Whether one is
registered for Keeper is the owner's step (KU-F); KU-7 does not start until it
exists.

## 6. The web clipper (KU-8)

A browser extension in `apps/web-clipper` (TypeScript, Manifest V3, one code
base for Chrome and Firefox, built with esbuild into `dist/chrome` and
`dist/firefox`), a new turbo-package component `web-clipper` whose `verify`
profile builds and typechecks it.

**What it does.** The toolbar button opens a 360px popup in Keeper's look:
the workspace (remembered), "Save to" (a page picker with recent pages and
search, through the API), the title (editable, from the page), and "Save
page" / "Save selection". The content script extracts the article with
`@mozilla/readability` (Apache-2.0) and converts it to Markdown with
`turndown` (MIT); the background worker creates a child page with the title,
a bookmark line with the source URL, and the Markdown through
`POST …/pages` with `content` (§1.1). Images stay as links to their source
(uploading them is keeper-files' job, later). A toast "Saved to <parent>" with
Open.

**Signing in.** The extension holds a session of its own, never an API key
(a workspace key in a browser extension is too broad and would attribute
clips to a service principal instead of the person). Flow:

1. The popup's "Connect" opens `https://<app>/clipper/connect?nonce=<random>`.
2. That app page (signed in, `src/app/clipper/connect/page.tsx`) shows
   "Connect Keeper Web Clipper?" with Connect and Cancel.
3. Connect calls a new identity route,
   `POST /v1/auth/sessions/delegate { label: "Web clipper" }`, which creates a
   new `sps_ses_` session for the same user, labelled, with a 90-day TTL, and
   returns its token once.
4. The page posts `{ type: "keeper-clipper", nonce, token }` with
   `window.postMessage` to its own origin; the extension's content script,
   injected only on that path of the app's origin, checks the nonce and the
   origin and hands the token to the background worker, which keeps it in
   `chrome.storage.local`.

My account gains "Connected apps": the delegated sessions with label,
created and last used, and Revoke (new identity routes
`GET /v1/auth/sessions?delegated=1` and `DELETE /v1/auth/sessions/{id}`).
"Sign out everywhere" revokes them too. The extension calls the edge from its
background service worker with host permission for the edge origin, which in
Manifest V3 is not subject to CORS, so `apps/api-edge/src/cors.ts` does not
change. This flow changes sign-in and gets an independent review.

**Publishing** to the Chrome Web Store (a one-time developer fee) and Firefox
Add-ons is the owner's step (KU-G); until then the PR documents loading the
unpacked build.

## 7. MCP

No new tools: agents already do what the API does through keeper-mcp, and
automations are configured by people. `get_database` lists a database's
automations by name and trigger so an agent can explain why a value changed.

## 8. Events, secrets, resources

Events: `automation.created|updated|deleted`, `automation.fired` (from
`emit_event`), `automation.disabled` (with the reason), `api_key` events are
the baseline's. New runtime secret `KEEPER_SECRET_KEY` (pages-worker). No new
Cloudflare resource: automations ride keeper-blocks' `WorkspaceScheduler`.

## 9. Parity row

From `parity-check.md`: **43** (automations, a public REST API, integrations,
web clipper).

## 10. Out of scope

- Time-based triggers ("every Monday", "when a date arrives"); automations on
  pages that are not database rows.
- Inbound webhooks that create rows (the API does that), Zapier or Make
  listings (they can use the API and webhooks).
- Slack OAuth app, unfurls and slash commands; GitHub issues; Jira, Linear,
  Google Drive.
- OAuth apps for third parties (a public OAuth provider for the REST API):
  keeper-mcp's OAuth serves MCP clients; a general one is later.
- A Safari extension (it needs an Xcode wrapper and an Apple account).
