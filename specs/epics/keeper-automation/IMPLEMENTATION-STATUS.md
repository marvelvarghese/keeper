# keeper-automation (KU) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KU1 — the public API and webhooks | KU-1 and KU-2 built | #171 |
| KU2 — database automations | | |
| KU3 — integrations and the web clipper | | |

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

## Pending checks (need a signed-in browser or a real key)

- KU-2 on stage: create a key in Settings, run the guide's curl example with
  it, revoke it and see the next call fail within 30 seconds; share a
  restricted page with it from the Share dialog.

## Found on the way, not fixed here

- `tests/contracts`, `tests/integrations-worker`, `tests/membership-worker` and
  `tests/config-worker` have failing tests on main (stale expectations; one
  missing `dependsOn` from web-console-next to api-edge). They are on
  `quick-check`, so CI does not run them.
