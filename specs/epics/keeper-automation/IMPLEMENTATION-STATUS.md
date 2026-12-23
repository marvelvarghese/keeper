# keeper-automation (KU) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KU1 — the public API and webhooks | Built | #171, #173, #176 |
| KU2 — database automations | Built | [KU-4](https://github.com/marvelvarghese/keeper/pull/178), [KU-5](https://github.com/marvelvarghese/keeper/pull/180) |
| KU3 — integrations and the web clipper | Built, with checks on stage and prod pending | [KU-6](https://github.com/marvelvarghese/keeper/pull/181), [KU-7](https://github.com/marvelvarghese/keeper/pull/184), [KU-8](https://github.com/marvelvarghese/keeper/pull/206) |

## Departures from the design

- **KU-1, whoami.** The design documents `GET /v1/auth/session`, which answers
  a person's session only. The document lists `GET /v1/auth/resolve`, which
  answers an API key too.
- **KU-1, the format parameter.** `GET …/content` already existed inside
  pages-worker and answers editor blocks to mcp-worker and meetings-worker.
  Markdown is `?format=markdown`, required in the public document;
  `&blockIds=1` adds the ids `after` takes.
- **KU-1, body size.** A create with `content` may be 512 KiB of JSON (256 KiB
  of Markdown, escaped). Without `content` it is held to 16 KB as before.
- **KU-1, the served document.** `src/generated/openapi.json` is committed, not
  made in the deploy; the coverage test fails when it is behind the YAML
  (`pnpm --filter @saas/api-edge openapi` writes it).
- **KU-1, the edge's tests now gate.** `tests/api-edge` was on `quick-check`,
  which installs and runs nothing, and 13 of its tests failed on main because
  a comment stripper cut `https://` values. They are fixed and the component
  is on `verify`.
- **KU-1, `events.md` is by hand** until KU-3 generates it from the catalogue.
- **KU-9 (security fix, before KU-7 registers the App).** The GitHub App's
  setup callback, inherited from the baseline's saas-integrations epic, bound
  whatever `installation_id` the redirect carried to the pending connection
  its signed state named, and the installation upsert replaced an existing
  binding. So any member who could start a connect could bind another
  workspace's installation of the App to their own, without touching GitHub.
  It was latent: the App is not registered on stage or prod. Now the callback
  stores nothing; the member who started the flow completes it through
  `…/integrations/github/complete`, which needs GitHub's user authorization
  during the install and checks the installation against
  `GET /user/installations` and that the user owns the installation's account
(an org admin, or the account itself), after the member confirms the account
on the app's page; a bound installation is never re-bound, and revoking a
connection releases its installation. The App
  must have "Request user authorization (OAuth) during installation" on; see
  `apps/integrations-worker/docs/runbook.md`.
- **KU-2, a key's share is capped.** A person's grant can raise them above
  their role; a key's cannot. A Read key shared a page to edit still only
  reads, and a key never takes `full`. The Share dialog offers only the roles
  that mean something.
- **KU-2, who sees Connections.** Listing keys needs an owner or admin, so
  only they are offered keys to share with. Another person with full access
  sees a shared key as "A connection" and can remove it.
- **KU-2, two fixes in the baseline's routes.** `POST …/api-keys` was answered
  through the idempotency store, which kept the secret in KV for a day and
  would replay it to anyone sending the same key, before the caller was
  checked; it is out of the store. And an admin could create an `owner` key;
  only an owner can now.
- **KU-2, keys and agents.** A key could create an agent connection, whose
  token kept working after the key was revoked or expired. A key makes no
  connection now, and one made earlier does not resolve. Revoking a key also
  removes its role. A Read key does not comment, though a viewer does.
- **KU-2, "last used"** was never written. It is, at most once a minute.
- **KU-2, still open.** An admin can still make a *person* an owner through
  the members and invitations routes, so the owner-key rule alone does not
  keep an admin from becoming one. Those routes belong to membership-worker.
- **KU-2, "Limit to a teamspace"** waits for keeper-teams.
- **KU-3 changes the delivery engine**, which the design left alone, because
  it did not work. A real delivery failed `webhook-verifier` (an ISO timestamp,
  and the secret without its `whsec_`). A retry sent `data: {}`. `page.*`
  matched nothing. A project's subscription got the whole workspace's events.
  Redirects were followed, and any `https://` host was accepted.
- **KU-3, the secret comes with the new endpoint.** `POST …/endpoints` answers
  with it, so adding one takes no rotation. That answer and rotation's are out
  of the idempotency store.
- **KU-3, restricted pages.** A webhook takes events out of Keeper, so an event
  about a page under a restriction has no title, file name or values. The audit
  log still names the page. `page.purged` and `file.deleted` never carry a
  name: the page is gone by then, and with it where it was.
- **KU-3, `database.row.updated` has no audit entry.** People edit cells all
  day; the audit log stays about what shapes the workspace.
- **KU-3, delivery on D1.** No outcome was ever written: three updates called
  `now()`, which SQLite does not have, and tests used a mock repository. So
  nothing was retried, "Replay" failed, and deleting always answered 404.
  `tests/webhooks-worker/src/delivery-d1.test.ts` now runs dispatch, retry and
  replay on the real schema. Migration 500 lets a delivery be replayed, and
  marks old rows as failed with "Result not recorded".
- **KU-3, an endpoint gets events from when it was turned on.** Before, the
  first one in a workspace was sent the whole history, unredacted.
- **KU-3, names are checked again when a delivery is sent**, so a retry or a
  replay of an event about a page restricted since then has no title.
- **KU-3, one slow endpoint** no longer holds up the others: a workspace gets
  20 seconds of a run, and an endpoint that timed out waits for the next one.
  An event is sent about 5 seconds after it happens at the earliest.
- **KU-3, builders and viewers can still list endpoints and deliveries over
  the API** (`organization.webhook.read`), though Settings shows them to owners
  and admins. A URL that carries a token is readable to them. This is the
  baseline's policy; narrowing it is the owner's call.
- **KU-3, an endpoint made with an admin's API key outlives the key.** Keys are
  for automating exactly this, and the endpoint shows in Settings.
- **KU-3, an endpoint's events can be changed** in Settings, which the design
  did not list.
- **KU-4, an automation runs as whoever last said what it does**, not always as
  who made it. Changing its triggers, conditions or actions, or turning it on,
  makes the caller its author, and all of it is checked with their access.
  Otherwise an editor could point someone else's access at pages of their own
  choosing. Its name, and turning it off, change nothing.
- **KU-4, the routes** are all under the database
  (`…/databases/{id}/automations/{aut}`), so one access check covers them.
  They need edit on the database, and a member or a key of the workspace:
  agents and guests are refused. Whoever can open the database sees, in
  `GET …/databases/{id}` and in `get_database` over MCP, that an automation is
  there, its name and what sets it off, but not what it does.
- **KU-4, triggers are a list** (`triggers`, at most 5), stored as such.
- **KU-4, what does not set one off:** an import, a template's copied rows, a
  restored version, a change to a row's name or its content, and a formula or
  rollup that comes out differently.
- **KU-4, conditions can't use a formula or a rollup.** They are checked inside
  the write's own batch, and those are computed after it.
- **KU-4, `@today` in an action is today in UTC**: there is no one at the
  keyboard whose time zone it could be.
- **KU-4, a retry goes on from the action that failed.** Rows it adds have an
  id derived from the run, and inbox items, emails and events are keyed by it,
  so a retry repeats none of them. Editing the actions stops half-done runs.
- **KU-4, a new row and its values are one batch now.** Before, they were up to
  three, and a failure between them left a row without its values.
- **KU-4, deleting a property an automation uses turns it off**, with the
  reason. Failing to ask membership or policy is a retry, never "lost access".
- **KU-4, a scheduler alarm that fails waits a minute** instead of throwing, so
  reminders and automations do not hold each other up.
- **KU-4, text conditions are not `LIKE`.** D1 refuses a pattern over 50 bytes
  when it runs, which here would be inside someone's edit. This is the shared
  query compiler, so it holds for view filters as well. Each automation's
  conditions are also run once when it is saved.
- **KU-4, an alarm counts its calls** (550, `automations/meter.ts`; D1 allows
  1,000) and stops between two actions, or two related rows. The run goes back
  in the queue where it was, and that is no attempt.
- **KU-4, a two-way relation sets off both databases' automations**, whichever
  end the link was changed from.
- **KU-4, a key's automation is turned off once the key is revoked or
  expires**, and a person's runs with the email they have now, since a page may
  be shared with that.
- **KU-4, an editor of the database sees all an automation does**, ids and
  values for databases they can't open included. They could change it anyway,
  and a hidden part would be worse: they would be the author of something they
  had not seen.
- **KU-4, a lost wake is made up for daily.** The scheduler is woken after the
  write; if that never reaches it, the run waits for the next wake in the
  workspace, or for the daily cron.
- **KU-5, the filter builder is a component of its own**
  (`components/databases/filter-builder.tsx`): the view bar and an automation's
  conditions share it. A condition on a deleted property is shown, with Remove;
  before, it was hidden and could not be got rid of.
- **KU-5, saving what an automation does makes you the one it runs as.** The
  dialog says so ("Runs as you") before you save.
- **KU-5, the button is not there for guests**, who the routes refuse.
- **KU-6, only owners and admins add, change, test and remove Slack channels.**
  Any member of the workspace can list their names, and can pick one for an
  automation on a database they can edit. What that automation posts is read by
  whoever is in the Slack channel, as its author chose.
- **KU-6, the message is plain text with a link to the row under it.** In
  Slack's own markup a row's name could call a whole channel (`<!channel>`),
  and a public form can name a row.
- **KU-6, a channel that Slack says is gone fails the run at once**, without
  the three more tries. A test that arrives, or a new URL, turns it on again.
- **KU-6, a message can arrive twice.** Slack's webhooks take no key to tell a
  repeat by, so a message Slack took but did not answer for in 5 seconds is
  sent again.
- **KU-6, a Slack 429 is kept to** (`Retry-After`, up to 5 minutes), and a run
  waiting behind it uses no attempt.
- **KU-6, `KEEPER_SECRET_KEY` is made by the deploy and never replaced**, as
  sync-worker's ticket secret is: a new key would make every stored URL
  unreadable. It is left out of `runtimeSecrets`, so nothing seeded in orun
  can overwrite it.
- **KU-6, a run whose channel is off or removed is skipped, not failed**, so a
  broken channel does not turn the automation off too.
- **KU-7 did not wait for the GitHub App.** It is built and tested against
  stand-ins. Until the App's id, private key and webhook secret are set, and
  the workspace has connected an account (KU-9), every URL is a plain link.
- **KU-7, integrations-worker says which pull requests changed, not what they
  are like now.** pages-worker then asks, as it does for a new URL. An event
  can arrive late or out of order, and says nothing of drafts or checks as a
  whole; GitHub's own answer is always the latest.
- **KU-7, the look-up follows the write**, in the workspace scheduler, a few
  seconds later: GitHub being slow never holds up a row. It is tried four
  times, and open pull requests are asked about once a day as well.
- **KU-7, the repository must belong to an installation this workspace
  connected.** That is asked of GitHub first, since an installation's token
  can read any public repository. Anything else is a plain link.
- **KU-7, only a member's URLs are looked up**, not a guest's or a public
  form's: they could otherwise read the titles of a private repository's pull
  requests one number at a time. Once shown, a title is seen by everyone who
  can open the row.
- **KU-7, a pull request's first state sets off automations too** (pasting a
  merged one "becomes merged"), except in an import, a copy of a template, a
  URL an automation wrote, and one GitHub said nothing of when it was pasted:
  connecting GitHub must not set off an automation for every old row.
- **KU-7, disconnecting GitHub takes the titles away.** integrations-worker says
  when what the App can see changes (connected, suspended, removed, a
  repository added or taken away) and the links are asked about again. The
  last state is remembered, so only a real change sets something off later.
  A link GitHub says nothing of is also asked about weekly.
- **KU-7, GitHub's rate limit is kept to**: the workspace's links wait as long
  as GitHub says, up to an hour. The look-up is the scheduler's last job.
- **KU-7, an agent kept to one page looks nothing up**, for the same reason as a
  guest. A workspace API key with Edit does, as a member would.
- **KU-7, fewer than 32 calls between Workers in an alarm.** Cloudflare allows 32
  a request, and one person's access takes five, so an automation from KU-4
  that notified many people would have failed. The scheduler now counts them,
  asks each question once, and goes on in its next alarm; a message to fifty
  people takes a few alarms.
- **KU-7, `checks` puts all check runs of the last commit together**: any
  failed or cancelled is a failure, then any unfinished is pending. The older
  commit statuses are not read.
- **KU-8, the clipper's session can do three things**: list workspaces, list and
  search pages, and create a page (`isDelegatedRoute` in
  `packages/contracts/src/auth.ts`, held at the edge). The design gives it all a
  sign-in can do. It cannot make, list or end sessions either, only log itself
  out.
- **KU-8, the app looks for the extension before it makes a session**, and ends
  the session if the extension doesn't say it kept it. In the design the token
  is made and posted whether or not anyone is there.
- **KU-8, the nonce is tied to the tab** the extension opened, works once and
  for 30 minutes.
- **KU-8, `GET /v1/auth/sessions`** lists delegated sessions only, so there is no
  `?delegated=1`. "Sign out everywhere" does not exist in the app, so nothing
  was added to it.
- **KU-8, ending a session takes up to 30 seconds** at the edge, whose cache of
  who a token is lasts that long, as for a sign-in.
- **KU-8, a long article is cut** to what a page takes (about 180 blocks) with a
  line that says so.
- **KU-8, where a workspace requires single sign-on (KT-6)** a clipper's session
  ends with the sign-in it came from, 30 days at most, so the provider is asked
  as often as without one. Turning the requirement on ends no session there
  already is, a clipper's (up to 90 days) included.
- **KU-8, `/v1/auth/joinable-workspaces` (KT-6) refuses a delegated session.** It
  goes to identity past the edge's gate, and would have let a clipper join a
  workspace. A new route of that kind must ask for the session's label itself.
- **KU-8, `GET /v1/auth/resolve` and the edge answer 401 when identity's
  database fails**, as before. The clipper therefore keeps its token on a 401.
- **KU-8, "Save to" offers pages**, not databases or their rows.
- **KU-8, it is called "Memorize Web Clipper"**, the product's name in the app
  and on the desktop, not "Keeper Web Clipper".
- **KU-8, migration `700`** adds the label to `identity_sessions`.

## Pending checks (need a signed-in browser or a real key)

- KU-2 on stage: create a key in Settings, run the guide's curl example with
  it, revoke it and see the next call fail within 30 seconds; share a
  restricted page with it from the Share dialog.
- KU-3 on stage: add an endpoint in Settings, create a page, and see the
  delivery arrive within a minute and pass `webhook-verifier`; then Replay,
  Turn off, Rotate secret and Delete.
- KU-4 on stage: an automation "Status becomes Done → notify Assignee" fires
  within seconds of the edit, and its email arrives.
- KU-5 on stage: in the view bar's ⚡, build "When Status becomes Done, set
  Completed on to today and notify Assignee", change a row, and see the date,
  the inbox item and the run in the log. Seen so far only in a browser against
  a made-up API, at desktop width and at 375px, by keyboard as well.
- KU-6 on stage: Settings → Integrations, add a channel with a real incoming
  webhook, Send test, and an automation that posts when a row is added. The
  owner supplies the webhook URL; so far only a stand-in for Slack has been
  posted to.

- KU-7 on stage: with the GitHub App set up, paste a test pull request's URL
  into a row and see its title and checks; merge it and see the chip turn
  "Merged" and an automation on it set Status to Done. The chip has not been
  seen in a browser.
- KU-8 on stage: load the unpacked stage builds in Chrome and in Firefox,
  connect, save an article under a chosen page and open it; see it in Connected
  apps, Revoke, and see the next save ask to connect. So far both builds have
  connected through the real app page, saved an article under a chosen page and
  disconnected, against a made-up API, in Chromium and in Firefox 159.
- Parity row 43 on prod (`specs/epics/keeper-core/parity-check.md`), once the
  checks above have passed.

## What the owner supplies

- KU-6: a Slack incoming webhook URL for each channel.
- KU-7: the GitHub App (KU-G) and its secrets.
- KU-8: a Chrome Web Store account (a one-time fee) and a Firefox Add-ons
  account. Publishing steps are in `apps/web-clipper/docs/runbook.md`.

## Found on the way, not fixed here

- `packages/db/src/config/repository.ts:266` also calls `now()`, so that update
  fails on D1.
- `tests/contracts`, `tests/integrations-worker`, `tests/membership-worker` and
  `tests/config-worker` have failing tests on main (stale expectations; one
  missing `dependsOn` from web-console-next to api-edge). They are on
  `quick-check`, so CI does not run them.
