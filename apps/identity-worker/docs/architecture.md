# identity-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/identity-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `policy-worker`, `membership-worker`, `notifications-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.
- **`PLATFORM_DB`** is a D1 binding. SQLite types apply: timestamps are
  ISO-8601 text, JSON is text, booleans are 0/1, and there is no
  interactive transaction (see `packages/db/src/d1`).

## Email domains and single sign-on (keeper-teams KT-6)

`src/sso` and `src/handlers/sso-*.ts`. A workspace proves an email domain
with a TXT record at `_keeper.<domain>` (looked up over DNS-over-HTTPS) and
may then let its people join, sign them in through its identity provider, and
require that.

A sign-in through a provider takes these steps:

1. `POST /v1/auth/sso/start` with the email. If its domain is verified and the
   workspace has an active connection, the answer is an address to go to.
2. `GET /v1/auth/sso/{sso}/begin?ticket=…` on the API's own host. The app is
   on another site, so a cookie can only be set here. It sets `sp_sso_…`,
   one for each sign-in, which ties the rest to this browser, and goes on to the provider.
3. `GET …/oidc/{sso}/callback` or `POST …/saml/{sso}/acs`. The answer is
   checked, the person is found or made, joined to the workspace, and sent to
   the app's `/auth/callback` with a session in the fragment.

- **One-time things** (tickets, states, SAML request ids and seen assertions)
  are rows of `identity_sso_once`. Taking one is a single `DELETE …
  RETURNING`, so of two answers at once one wins; KV could not promise that.
- **Only an email at one of the workspace's verified domains gets in**,
  whatever the provider says. A provider speaks for its workspace alone. An
  OpenID provider must also say `email_verified`, unless an owner has said it
  can be trusted without; Google must name the company's own Workspace (`hd`).
- **A verified domain is looked up again about once a day**
  (`src/sso/live-domain.ts`), by the first sign-in that finds it due. Three
  days without its record end the verification; another workspace that proves
  the domain while the record is gone has it at once. If DNS does not answer,
  nothing changes.
- **A refused sign-in** leaves an `sso.sign_in.failed` security event with the
  connection and the reason.
- **The app takes a session from `/auth/callback` only for a sign-in its own
  tab began**: the return address carries a random value the tab kept
  (`apps/web-console-next/src/lib/sign-in-attempt.ts`).
- **SAML signatures are `@node-saml/node-saml`'s to check.** `src/sso/saml.ts`
  adds what that library only warns about: `Destination`, `Recipient`, a
  DOCTYPE, SHA-1. It is loaded when a SAML sign-in needs it.
- **OpenID Connect** uses `jose` for the `id_token`, with PKCE, state and
  nonce. The issuer and what its discovery document names must be public
  `https` addresses.
- **Client secrets** are encrypted with `SSO_ENCRYPTION_KEY` (AES-GCM) and
  never returned.
- **"Require single sign-on" is asked wherever a session is made**: the email
  code (asking for one and using one) and Google and GitHub. If it cannot be
  read, nobody is let in.
- Joining a workspace is membership-worker's write
  (`POST /v1/internal/membership/members`): it keeps the plan's member limit,
  gives someone who was invited the role of their invitation, and without one
  never brings back someone who was removed.

## Sign-in codes (keeper-release KR-13)

- **A code works for 10 minutes, once**, and takes five wrong tries.
- **An address has a limit on wrong tries too**, over all its codes
  (`LOGIN_TRIES_PER_HOUR` and `_PER_DAY`). Past it, its codes pause until the
  tries age out. A pause touches codes only: open sessions stay, and Google, GitHub and a workspace's own provider still work.
- **All of it is one statement** (`consumeLoginChallenge` in
  `packages/db/src/identity/repository.ts`): it uses the code up or counts the
  try, so requests sent together are each counted.
- **There are two answers**: the code isn't right (404), or it can't be used any
  more and a new one is needed (422), whatever the reason. A pause is 429
  `sign_in_paused` when a code is asked for. All are the same whether or not
  the address had an account. The reason is in the security event's `outcome`:
  `invalid_code_or_challenge`, `expired_challenge`, `already_consumed`,
  `too_many_tries`, `address_paused`.
- api-edge also limits signing in per client IP (`auth` in `rate-limit.ts`).

### Length, and how many are sent (KR-14)

- **A code has six or eight digits.** `SIGN_IN_CODE_LENGTH` says which is sent;
  both are taken, each challenge knows its own (`code_length`), and
  `delivery.codeLength` tells the app how long its field is. A code of the other length is not a
  try: it answers 422 `wrong_code_length`, with a sentence that also tells
  somebody with an old copy of the app, whose field holds six, to open it anew.
- **Codes sent are limited** over an hour and a day, in the statement that
  saves the code (`createLoginChallenge`), so requests sent together are each
  counted:

  | | An hour | A day | Why |
  |---|---|---|---|
  | One address | 10 | 24 | More than somebody needs whose emails go astray; a bound on what an inbox can be sent |
  | One address, from one client network | 5 | 12 | Half, so that one network alone can't use up what somebody elsewhere needs |
  | One client network, all addresses | 60 | 300 | An office or a class signing in from one IPv4 address on one morning |

- **Past a limit** `login/start` answers 429 `too_many_codes` with when to ask
  again (`details.retryAfterSeconds`, `Retry-After`, and in the sentence).
  It is the same whether or not the address had an account, and codes already
  sent go on working. The event is `login.challenge.refused` with
  `too_many_codes_for_address` or `too_many_codes_from_network`.
- **The client network** is an IPv4 address or an IPv6 /64, which api-edge
  passes on in `x-client-network` for `login/start` alone. It is kept with the
  code for the limit and cleared by the daily run once it is a day old.
- **Known limit: codes for one address can be held up by somebody else**, for a
  while, from several networks: by asking for codes, or by wrong tries. It ends by
  itself and touches neither open sessions nor the other ways of signing in.
  What would end it is a way in that doesn't share a count with strangers: a
  passkey, or a browser that signed in before being counted apart.

## SCIM (keeper-teams KT-7)

`src/handlers/scim-tokens.ts` keeps a workspace's tokens (hashed, at most
five) and tells api-edge whose one is. `src/scim/users.ts` is
`/scim/v2/{org}/Users`.

- **A person belongs to a provider once it has added them**
  (`identity_scim_users`). It sees nobody else, not even other members.
- **Only an email at one of the workspace's verified domains** can be added or
  brought back.
- **Whether someone is `active` is their membership**, asked of
  membership-worker each time, so a person an admin removed reads as inactive.
- **Deactivating or deleting** removes the membership first and then ends the
  person's sessions, everywhere they are signed in: their account is the
  company's. `off_since` and `signed_out_since` hold the time of the removal it
  was done for, as membership-worker answers it: a retry finishes it, a repeat
  does nothing, and somebody let back in since is turned off anew. If their email's domain is no
  longer the workspace's, they lose the membership and stay signed in.
- **An owner is not removed**, by deactivating or deleting, whether or not there
  is another (409): admins make the tokens, and only an owner removes an owner.
  The refused request changes nothing, so the owner stays signed in as well.
  Once an owner has changed their role, the provider's next try works.
- **A deactivation is not refused for what else the request says**, such as a
  new `userName`: that part is left as it was, and the answer shows it.
- **Somebody who is off stays out**: no joining by their domain or through the
  provider, and invitations sent before they were turned off are revoked. An
  invitation sent afterwards works: that is an admin's own decision.
- **A token goes on working when its maker leaves**: it is the workspace's, and
  provisioning must not stop with an admin. Settings shows who made each.
- **An API key does not.** membership-worker revokes the keys somebody made,
  and those made with these, in the batch that removes them
  (`packages/db/src/membership/leave.ts`), and a key is only made while its
  maker is in the workspace.
- **A name is shown to the provider** while the person is a member or at one
  of the workspace's domains.
- The edge keeps a session's answer for up to 30 seconds, so a session can work
  that much longer.

## Sign-in history is kept 12 months (keeper-release KR-11)

A cron, `43 3 * * *` in stage and prod, runs `src/sign-in-history.ts`. It
deletes what is older than 365 days (`SIGN_IN_HISTORY_DAYS`):

- **every row of `identity_security_events`**, by `occurred_at`. So
  `GET /v1/auth/security-events` goes back 12 months at most;
- **rows of `identity_sessions` and `identity_login_challenges` that have also
  expired**, by `created_at`. A session that still works is never deleted.

Each run takes at most 20 batches of 1,000 rows a table, oldest first; the next
day's run takes the rest. A table that fails does not stop the others. People,
API keys and the workspace's audit log (`events_*`) are not touched.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.
