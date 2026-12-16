# keeper-automation (KU) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KU1 — the public API and webhooks | | |
| KU2 — database automations | | |
| KU3 — integrations and the web clipper | | |

## Departures from the design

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
