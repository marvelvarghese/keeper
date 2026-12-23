# keeper-release — design

## 0. What the as-built code fixes before this epic starts

- **Email.** `apps/notifications-worker/wrangler.template.jsonc` sends through
  the Cloudflare Email Service `send_email` binding (`EMAIL`) with
  `NOTIFICATIONS_PROVIDER: "cloudflare-email"` on stage and prod, from
  `EMAIL_FROM_ADDRESS: "no-reply@mail.keeper.example.com"`. Stage has
  `DEBUG_DELIVERY: "true"` (the code comes back in the API); prod does not, so
  prod tries to send from a domain that does not exist and nothing arrives.
  The template's own comment lists the prerequisites: Workers Paid, a sending
  domain verified in Email Service (DKIM/SPF), and the from address on it.
- **OAuth.** `apps/identity-worker/wrangler.template.jsonc` prod sets
  `GOOGLE_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_ID` to values inherited
  from the baseline build, `OAUTH_REDIRECT_BASE_URL` to
  `https://keeper-api-edge-prod.cookpool.workers.dev`, and
  `OAUTH_ALLOWED_CONSOLE_ORIGINS` to the placeholder custom origin and the
  workers.dev console. `GOOGLE_OAUTH_CLIENT_SECRET`, `GITHUB_OAUTH_CLIENT_SECRET`
  and `OAUTH_STATE_SECRET` are declared runtime secrets
  (`apps/identity-worker/component.yaml`) and are not set on prod. Whose OAuth
  apps those client ids belong to, and whether they list Keeper's callback,
  is not known from the repository.
- **Domain.** `infra/terraform/cloudflare-domain` is parked
  (`subscribe.environments: []`), and `keeper.example.com` stands in across
  `intent.yaml`, the edge's CORS (`CONSOLE_CUSTOM_DOMAIN`), identity's
  allowed origins, notifications' from address, billing's return URL and the
  edge's CORS tests. `ai/context/operations.md`, "Setting the domain later",
  is the procedure, and it is one pull request after the owner creates the
  zone. `.rebrand/values.json` has `productdomain: ""`.
- **The leftover build.** Repository `marvelvarghese/notepool`, Orunbase
  workspace `notepool` (`ws_E6DGPGYZ`), its Workers on the `cookpool`
  workers.dev subdomain and D1 databases `notepool-stage` and `notepool-prod`.
  Its identity worker is still public on workers.dev (Keeper's was fixed in
  KP-8; notepool was abandoned before). Deleting any of it is the owner's
  call (STATE §8).
- **Import needs** R2 (keeper-files' bucket and upload route: an export zip
  is uploaded like any file), `packages/blocks` (keeper-mcp: Markdown →
  blocks without a DOM; keeper-core risk KP-A), and databases (keeper-databases).
  BlockNote's own Markdown helpers need a DOM and do not run in a Worker.
- **No cron.** The account is at its five-cron limit (baseline map §8), and
  nothing in the repository uses Queues. Long work cannot be a cron job.
- **Seeding.** A new page is seeded with one root paragraph (`seedDoc` in
  `apps/pages-worker/src/doc/merge.ts`) so two writers never make two roots. A
  copied or imported page must NOT be seeded and then given another document's
  state; it gets the copied state as its first update instead.
- **The repository** carries no `LICENSE`. It is built from `cirrus-baseline`
  `baseline-v29`, which carries none either.

## 1. Prod sign-in (KR1)

Two paths; the owner picks one or both. Email matters more: invitations and
keeper-sharing's guest shares are emails, so prod without mail has members
who cannot be invited.

**Email.** The owner provides a domain in the Cloudflare account (the same
zone as the custom domain, §2), on the Workers Paid plan, and verifies
`mail.<domain>` in Email Service, which publishes the SPF, DKIM and DMARC
records Cloudflare lists for it. KR-1 then sets `EMAIL_FROM_ADDRESS` to
`no-reply@mail.<domain>` and `EMAIL_FROM_NAME` to the product name in the
template's stage and prod blocks, and leaves `DEBUG_DELIVERY` on for stage
only, so stage keeps its dev codes for testing.

**Google.** The owner creates (or confirms they own) a Google OAuth web
client whose authorised redirect URI is
`https://keeper-api-edge-prod.cookpool.workers.dev/v1/auth/oauth/google/callback`
(and the stage equivalent if wanted), and whose consent screen is published.
KR-1 sets `GOOGLE_OAUTH_CLIENT_ID` in the template; the owner sets the
secret with `orun secrets set GOOGLE_OAUTH_CLIENT_SECRET --org ws_P02N2KWX
--env prod`, and `OAUTH_STATE_SECRET` the same way if it is absent (checked by
name only). The agent never sees the secret. GitHub is the same with
`/v1/auth/oauth/github/callback`, optional.

Rejected: turning `DEBUG_DELIVERY` on in prod. It returns sign-in codes in the
API to anyone who asks for one, which is account takeover by email address.

## 2. The custom domain (KR1)

Exactly `ai/context/operations.md` "Setting the domain later", as one pull
request after the owner creates the zone: replace `keeper.example.com`
everywhere `git grep` finds it, set `productdomain` in
`.rebrand/values.json`, restore the `subscribe` block in
`infra/terraform/cloudflare-domain/component.yaml`, merge, let convergence
attach `stage.<domain>` and `prod.<domain>` to the console, and run the docs
phase so `ai/context/deployment.md` records the URLs (that file is never
hand-edited). The API stays on workers.dev; the OAuth redirect does not move.

## 3. Import jobs (KR2)

```
kp_import_jobs
  id             TEXT PK      imp_<32hex>
  org_id         TEXT
  created_by     TEXT
  source         TEXT         notion | markdown
  file_id        TEXT         the uploaded zip (kp_files, keeper-files)
  parent_id      TEXT         where the imported tree goes; null = top level
  root_page_id   TEXT         the page made for the import's top, once made
  state          TEXT         queued | running | done | failed | canceled
  total, done    INTEGER      entries planned, entries finished
  errors         TEXT         JSON: up to 100 { path, reason }
  created_at, updated_at, finished_at TEXT

kp_import_items
  job_id         TEXT
  path           TEXT         the entry's path inside the zip
  kind           TEXT         page | database | row | image | skip
  page_id        TEXT         the page made for it, once made
  state          TEXT         pending | created | filled | failed
  PRIMARY KEY (job_id, path)
```

**Running.** `POST /imports` records the job and wakes one Durable Object,
`ImportJob`, named by the job id, a new class in `apps/pages-worker`
(SQLite-backed, like the edge's `RateLimiterDO`; Durable Objects need no new
token scope). Each alarm does one step of at most 25 entries or 20 seconds,
writes its progress to D1, and sets the next alarm. A crash or a deploy
resumes from `kp_import_items`; every step is idempotent because an item that
is `created` is not created again.

**Reading the zip.** The zip is never loaded whole. The first step reads the
central directory with an R2 range read from the end of the object and plans
every entry into `kp_import_items`; each later step range-reads its entries
and inflates them with `fflate` (pure JavaScript, no DOM). A Notion export
that nests `Part-1.zip`… inside the outer zip is handled one level deep. Cap:
500 MB per zip and 10,000 entries; past that the job fails with a reason.

**Order.** Pass 1 creates every page and database top-down (so parents
exist), with titles and icons, unseeded. Pass 2 fills bodies: Markdown →
blocks through `packages/blocks`, internal links rewritten from relative
`.md` paths to the new `/w/<workspace>/p/<id>` URLs (a path → page id map is
`kp_import_items`), images uploaded into R2 as `kp_files` and pointed at, then
`buildAppendBlocksUpdate(null, blocks)` and `mergeUpdate` as the importing
member (the page's first update makes its root, §0). Pass 3 fills database
values. Unknown or unreadable entries become `errors`, never a failed job.

**Notion's export** (Markdown & CSV): a page is `Title <32 hex>.md`, its
children are in the folder `Title <32 hex>/`, a database is `Title <32
hex>.csv` (plus `_all.csv`) with its rows as `.md` pages in the folder. The
32-hex suffix is Notion's id, used to rewrite links and stripped from titles.
CSV columns become properties by inference over the column's values: number,
date (Notion's "December 10, 2026" and ISO), checkbox ("Yes"/"No"), select (at
most 50 distinct values, none containing ", "), multi_select (comma lists over
a small vocabulary), otherwise text. "Name" is the row title. Relations,
rollups, formulas and people arrive as text (keeper-core risk KP-O).

**A folder of Markdown**: the browser zips a picked folder with `fflate` (or
the person uploads a zip); folders become parent pages, `.md` files pages,
images their files, front matter `title:` the title.

Rejected: Cloudflare Queues (a resource and token scope never used here), a
cron (the account is at its limit), steps driven by the browser polling (the
import stops when the tab closes), and one long request (CPU and memory
limits end it at an unknown point with half a tree).

## 4. Export (KR2)

`GET /v1/organizations/{org}/pages/{id}/export?format=markdown|html&subtree=0|1`

- One page: `text/markdown` or `text/html` with `Content-Disposition`. Markdown
  from `packages/blocks`' blocks → Markdown (keeper-mcp); HTML from
  `blocksToHtml` (keeper-sharing KS-9), wrapped in a minimal standalone
  document with inline styles.
- A subtree: a zip streamed with `fflate`, laid out like Notion's (`Title
  <id>.md` and a folder per page with children), images fetched from R2 into
  the zip, a database as `Title.csv` plus its rows as pages. Capped at 500
  pages and 200 MB; past that, 413 with the cap. The access function
  (keeper-sharing) decides which pages of the subtree are included.
- Round trip: a page exported to Markdown and imported again has the same
  blocks (types, text, marks, nesting), ids aside. A test in pages-worker
  pins it for every KP1 block type.

## 5. Templates (KR2)

```
kp_page_templates
  page_id        TEXT PK      a page marked as a template
  org_id, created_by, created_at TEXT
```

- `PUT/DELETE /pages/{id}/template` (edit access) marks or unmarks a page.
  `GET /templates` lists them. `POST /templates/{id}/use { parentId? }` copies
  the template and its sub-pages (at most 200) into new pages: titles, icons,
  covers, documents (the template's stored state as the new page's first
  update, never on top of a seed), database properties, views and rows with
  their values. Links inside the copy that point into the template's subtree
  point at the copies. A copy keeps the privacy of the page it was made from,
  for the person copying (KR-15).
- The template page itself stays a normal page in the tree, where people
  edit it.

Rejected: built-in starter templates shipped in code. They would need
translating, styling and maintaining, and a workspace's own templates are
what people reuse. A gallery can follow.

## 6. The app (KR2)

- **Settings → Import.** Two rows: "Notion" (accepts a `.zip`, one faint
  line naming Notion's "Markdown & CSV" export) and "Markdown" (a folder or a
  zip). Below, jobs as one line each: source, started, a progress bar with
  "37 of 50", then "Open" when done, or the error count with a disclosure
  that lists them.
- **Export.** The page's ⋯ menu gains "Export" → a small dialog: Markdown or
  HTML, "Include sub-pages", Export (downloads).
- **Templates.** The page's ⋯ menu gains "Use as template" (a check). Home's
  "New page" and the sidebar's + gain a chevron menu: "Empty page", then the
  workspace's templates by icon and title.

## 7. MCP tools

`export_page { pageId, format }` returns Markdown or HTML (one page, no
subtree). `create_from_template { templateId, parentId?, title? }` (write
connections). Both through the access function. Import is not a tool: it
takes a file upload, which MCP clients do not do well.

## 8. The open-source release (KR3)

- **Licence.** `LICENSE` with the AGPL-3.0 text, and the README naming it.
  BlockNote's core is MPL-2.0 and its `xl-` packages are not used
  (keeper-core KP-D). Keeper's code is derived from `cirrus-baseline`, which
  carries no licence, so publishing it needs sourceplane's say-so: OPEN
  (KR-A). KR-8 lands the file only once the owner has said yes.
- **CONTRIBUTING.md.** How work lands (STATE §5 in public form: the task,
  the branch, the trailer, one PR per task, the tests and the review rule),
  how to run the suites, the UI brief, and that security reports go to a
  private address the owner names.
- **docs/self-host.md.** For a stranger with a Cloudflare account and an
  Orunbase workspace: fork, set `.rebrand/values.json` (`reponame`,
  `productname`, `githuborg`, `orunWorkspace`, `subdomain`), connect the
  workspace's Cloudflare connection, and stand the product up with
  `orun baseline new <baseline> --local --out <checkout> --run-hooks --phase …`
  for the deployment phases, as `ai/context/operations.md` describes; then
  the secrets (`orun secrets set …`), the sending domain and OAuth from §1, and
  the first sign-in. A run-through by someone with a clean account is part
  of done.
- **Secrets scan.** `gitleaks` over every commit of every branch
  (`--log-opts=--all`), plus a manual read of files that carry identity
  rather than secrets: `ai/context/deployment.md`, `.rebrand/values.json`,
  `intent.yaml`, `docs/keeper/STATE.md` (account names, workspace ids,
  workers.dev subdomain). OAuth client ids are public by design. A real
  secret found means rotate first; then the owner picks rewriting history or
  publishing a fresh history (KR-D).
- **The name.** "Keeper" collides with Keeper Security's password manager,
  a registered software trademark (keeper-core KP-Q). OPEN (KR-B). If the
  public name changes, the cheap version renames the product display name
  (`productname`, the app's copy, the README) and keeps internal identifiers
  (`keeper-*` Workers, the D1 names, the repository) unchanged.
- **Public.** The owner flips the repository to public. Before that,
  keeper-sharing KS-6 (the access review) has passed, the scan is clean, and
  the licence and name are decided.

## 9. Events, secrets, Cloudflare resources

Events: `import.started`, `import.finished` (with counts),
`page.exported`, `template.used`. Secrets: `GOOGLE_OAUTH_CLIENT_SECRET`,
`OAUTH_STATE_SECRET` (and GitHub's, optional) on prod, set by the owner.
Resources: a DNS zone and Email Service sending domain (owner), the custom
domains (Terraform, `cloudflare-domain`), one Durable Object class with its
migration in `apps/pages-worker/wrangler.template.jsonc`. No new bucket: zips
and images use keeper-files' bucket.

## 10. Parity rows covered (`keeper-core/parity-check.md`)

1 (on prod: sign up and sign in with an email code) is only verifiable after
KR1. 34 import a Notion export or Markdown files · 35 export to Markdown or
HTML · 36 start a page from a template · 37 read the source, self-host it.

## 11. Out of scope

Import through Notion's API, comments and history from Notion, import from
Confluence, Evernote, AFFiNE or AppFlowy; PDF and Word export; workspace-wide
export as a scheduled backup; a template gallery; a non-Orun self-host path
(plain `wrangler` deploys) unless the owner asks for it (KR-C); a
"Keeper Cloud" hosted signup page.

## 12. Sign-in history is kept 12 months (KR-11)

**Why.** `identity_security_events` gets a row each time somebody asks for a
sign-in code, signs in, fails to, ends a session, makes or removes an API key,
or changes their profile. A row can hold the IP address and the browser. It is
the only table that does: `events_event_log` has an `actor_ip` column and
nothing sets it. Nothing deletes these rows today, so a privacy page would have
to say they are kept without end.

**What is deleted**, once older than 365 days:

| Table | Row | Condition |
|---|---|---|
| `identity_security_events` | every event, whatever its type | `occurred_at` before the cutoff |
| `identity_sessions` | a session that is over (no IP, but when somebody signed in and was last seen) | `created_at` before the cutoff **and** `expires_at` in the past |
| `identity_login_challenges` | a sign-in code that is over | `created_at` before the cutoff **and** `expires_at` in the past |

A sign-in code's row also holds the client network that asked for it (an IPv4
address or an IPv6 /64), for the limit on codes sent (KR-14). That is cleared by
the first daily run after it is 24 hours old, so within two days.

A session that still works is never deleted, however old, so nobody is signed
out. No table has a foreign key to any of the three.

**What is not touched:** pages, meetings, files, people, accounts, API keys
themselves, and the workspace's audit log (`events_event_log`,
`events_audit_entries`), which its owners rely on.

**How.** identity-worker gets its first cron, once a day on stage and prod
(`43 3 * * *`), and a `scheduled` handler. Each run deletes in batches of 1,000
by id, oldest first, at most 20 batches a table; what is left goes the next
day. A failed table is logged and does not stop the others. The log line has
counts only: no ids and no addresses. The period is one constant
(`SIGN_IN_HISTORY_DAYS = 365`), not a setting.

**Schema.** One additive migration: an index on
`identity_security_events (occurred_at)`, and on `created_at` of the other two.
The indexes there now start with the user or the event type, so without these
every run would read the whole table. It takes the next free number when the
task lands.

**What a person sees.** Nothing in the app. `GET /v1/auth/security-events` and
the CLI's `security events` go back 12 months at most; their docs say so.

**Backups.** D1's Time Travel can still restore a deleted row for up to 30 days
on Workers Paid. The privacy page says so.

**Not in this task:** deleting an account or a workspace, which the owner put
off; until then it is done by hand on request.
