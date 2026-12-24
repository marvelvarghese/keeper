# identity-worker — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane via
`orun run --remote-state` with credential-free OIDC auth. The convergence
run is the deployment; the DAG orders this component after everything it
depends on. Failed lanes resume with `gh run rerun --failed`.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. There is no out-of-band mutation to undo — the
repo is the source of truth.

**Back past KU-8** (delegated sessions, on 2026-12-23), end those sessions
first, here and before rolling back api-edge: without that change the token of
a web clipper is a full sign-in. An operator runs, on that environment's
database:

```sql
UPDATE identity_sessions SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE label IS NOT NULL AND revoked_at IS NULL;
```

Migration 700 stays: older code does not read the column. So do 780 (KR-13)
and 790 (KR-14).

## Verify

The deploy lane's own verify/smoke is the gate. End-to-end behavior is
exercised through `api-edge` (this Worker has no public URL).

## Turning on OpenID Connect connections

SAML connections need nothing. OpenID Connect ones keep a client secret, which
needs `SSO_ENCRYPTION_KEY`: 64 hex characters, one per environment. Until it
is there, Settings → Security offers SAML only. The workspace's owner makes it
and stores it without showing it:

```bash
openssl rand -hex 32 | tr -d '\n' | orun secrets set SSO_ENCRYPTION_KEY --org <workspace> --env <env>
```

Then redeploy this Worker. **Do not change the key later**: client
secrets saved under the old one cannot be read, and each connection needs its
secret entered again.

## Someone is told that too many wrong codes were entered

Email codes for their address are paused (KR-13, see architecture.md). It ends
once the wrong tries are old enough: an hour, or a day at the most, after they
stop. Until then they can use Google,
GitHub or their workspace's provider with the same email. Their open sessions
are untouched. `identity_security_events` has the tries: `login.complete.failed`
by challenge, and `login.challenge.refused` by user.

## Someone is told that codes were sent recently

Their address, or their network, has asked for as many codes as it gets in an
hour or a day (KR-14, see architecture.md). The message says when there is room
again. The last code sent still works for its 10 minutes, and Google, GitHub or
their workspace's provider work at once. If a whole office meets the network's
limit, raise `CODES_PER_NETWORK` in `packages/db/src/identity/repository.ts`.

## Changing how many digits a code has

Set `SIGN_IN_CODE_LENGTH` to `"8"` or `"6"` for stage and prod in
`wrangler.template.jsonc` and deploy this Worker. Going to 8, the app that asks
the API for the length (KR-14) must be live first. Codes on their way keep
working either way. A copy of the app from before that shows room for six
digits only: it is told to open anew, and the new version is then there. To go
back to 6, review the limits in `packages/db/src/identity/repository.ts` in the
same change.

## Someone cannot sign in through their provider

- The app shows a general reason; the audit log of the workspace has
  `sso_connection.*` and `email_domain.*` entries for what changed.
- **"didn't sign you in, or its answer couldn't be trusted"**: for SAML, both
  the response and the assertion must be signed (Okta and Entra ID sign only
  the assertion until told otherwise), with SHA-256, by a certificate in the
  connection's settings; the name ID must be the email.
- **"didn't say that your email is confirmed"**: the provider leaves out
  `email_verified`, as Entra ID does. An owner can turn on "Trust emails it
  doesn't confirm" in the connection's settings, if people cannot change their
  own address there.
- **It worked and now nobody at the domain is sent to the provider**: the
  domain's TXT record has been gone for three days (`email_domain.lapsed` in
  the audit log). Put the record back and verify the domain again.
- **Each refused sign-in** is in `identity_security_events` as
  `sso.sign_in.failed`, with the connection's id and the reason.
- **A workspace locked out** because it requires single sign-on and its
  provider is down: owners who are still signed in (sessions last 30 days) can
  turn the requirement off in Settings → Security. If nobody is, an operator
  sets `require_sso = 0` for the domain in `identity_org_domains`.

## A provider's provisioning fails

What the provider's log shows, and what it means:

- **401**: the token was revoked, or is not a SCIM token of Keeper's.
- **404** on every request: the base URL is another workspace's.
- **400 `invalidValue`** when adding someone: their email is not at a verified
  domain of the workspace.
- **400 `mutability`**: the provider changed somebody's `userName`. Keeper does
  not change emails; remove the person there and add them with the new one.
  Turning somebody off works all the same.
- **403**: the workspace is at its plan's member limit.
- **409** when removing someone: they are an owner of the workspace. An owner
  changes their role in Settings → Members, and the provider tries again. If
  they are the only owner, make somebody else one first.
  Until then they are still a member and signed in.
- **409 `uniqueness`** for a group: a group of that name was made in Keeper.
  Rename one of them.
- **400 `invalidValue`** for a group: it has more than 2,000 people, or the
  workspace 500 groups.
- **429**: past 300 requests a minute; providers try again by themselves.

What a provider did is in the workspace's audit log, by "SCIM".

**When an admin leaves**, the API keys they made stop working, within 30
seconds, and stay revoked if they come back. A script that used one needs a new
key; the audit log has "its maker left the workspace" for each. The SCIM tokens
they made (Settings → Security) go on working, and with one they could let
themselves back in: make a new one, give it to the provider, and revoke theirs.

Keys of somebody who left before this was so (December 2026) are not revoked,
and have no access: a key does no more than its maker's role allows. Settings →
API keys lists them as "No access". If the person comes back they work again,
within the role they come back with, so revoke them by hand.

## The daily deletion of sign-in history

Every run writes one line, `identity.sign_in_history`, with how many rows went
from each table (`deleted`) and the tables that failed (`failed`). It never
names a row. A run in which a table failed also shows as failed in the past
events of the Worker's cron trigger in Cloudflare.

- **No line for a day**: the run did not start, or it threw. Check the Worker's
  cron triggers and their past events in Cloudflare.
- **`failed` names a table**: what is left goes the next day. If it fails again,
  check that D1 is well. Without migration `760_identity_sign_in_history` the
  deletion still works, but reads the whole table.
- **20,000 from a table, day after day**: more is due than a run may take. The
  limits are in `src/sign-in-history.ts`.
- **Too much was deleted**: remove the cron first, then restore from D1 Time
  Travel, which goes back 30 days. It restores the whole database, so ask the
  owner before.

Before 2027-12-09 nothing in Keeper is 12 months old, so any count but 0
on prod is a bug. On stage the exception is rows back-dated for a check; write
their times as `2025-01-01T00:00:00.000Z`, the format they are compared in.

## Common failures

- **An API key does less than it did, or nothing**: the role of whoever made it
  went down, or they left the workspace. A key never holds more than its maker
  does now (membership-worker's overview says how). Settings → API keys shows
  what each may do. Somebody with the role makes a new key for the script.
- **Missing `WIRING_*` secret at deploy**: the infrastructure terraform
  upstream has not applied — check that lane first; within one
  convergence run the DAG guarantees order.
- **Service-binding target missing (Cloudflare 10143)**: the target
  Worker does not exist yet on this account — converge the fleet before
  this lane (the bootstrap's two-pass landing handles first boot).
- **Smoke fails right after a first deploy**: a brand-new workers.dev
  route can 4xx for a few seconds; the lane already retries — persistent
  failure means a real regression.
