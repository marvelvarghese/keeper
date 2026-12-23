# integrations-worker — runbook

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

## Verify

The deploy lane's own verify/smoke is the gate. End-to-end behavior is
exercised through `api-edge` (this Worker has no public URL).

## Common failures

- **Missing `WIRING_*` secret at deploy**: the infrastructure terraform
  upstream has not applied — check that lane first; within one
  convergence run the DAG guarantees order.
- **Service-binding target missing (Cloudflare 10143)**: the target
  Worker does not exist yet on this account — converge the fleet before
  this lane (the bootstrap's two-pass landing handles first boot).
- **Smoke fails right after a first deploy**: a brand-new workers.dev
  route can 4xx for a few seconds; the lane already retries — persistent
  failure means a real regression.

## The calendar (keeper-meetings KG-15)

A member connects their own Google Calendar, read-only
(`calendar.events.readonly`); the app lists the day's meetings and offers
to take notes and record as one starts.

The flow: the app calls `…/calendar/google/connect` with a PKCE challenge
and its own origin; Google returns the browser to
`/ingress/calendar/google/callback`, which stores nothing and redirects to
`{app origin}/calendar/connected#code=…&state=…`; that page, signed in,
calls `…/calendar/google/complete` with the verifier. Only the member who
started the flow, in that workspace, can complete it, so a consent link
forwarded to someone else connects nothing. Until it is set up, every calendar
route answers 503 `calendar_not_configured` (connect) or an empty list, and
the app shows nothing.

To turn it on for an environment:

1. **Google Cloud console**, the OAuth client named by
   `GOOGLE_CALENDAR_CLIENT_ID` in `wrangler.template.jsonc` (the sign-in
   client today):
   - add the authorized redirect URI
     `{CALENDAR_OAUTH_REDIRECT_BASE_URL}/ingress/calendar/google/callback`
     (stage: `https://keeper-api-edge-stage.cookpool.workers.dev/ingress/calendar/google/callback`);
   - enable the Google Calendar API in the project;
   - add the scope `https://www.googleapis.com/auth/calendar.events.readonly`
     to the consent screen. It is a sensitive scope: while the app is in
     testing, only listed test users can connect; publishing needs Google's
     verification.
2. **`CALENDAR_APP_ORIGINS`** (a var) lists the app origins the callback may
   return to; keep it equal to identity-worker's `OAUTH_ALLOWED_CONSOLE_ORIGINS`.
3. **Runtime secrets**, by name, never echoed:
   - `GOOGLE_CALENDAR_CLIENT_SECRET` — that client's secret;
   - `SECRET_ENCRYPTION_KEY` — 64 hex characters (AES-256-GCM for the
     stored tokens), if not set already;
   - `INTEGRATIONS_STATE_SECRET` — any long random string (signs the
     connect state), if not set already.

   `orun secrets set <KEY> --org ws_P02N2KWX --env <env>`, then redeploy the
   Worker (bump its `# orun: redeploy` line) so the lane pushes them.

### Microsoft 365 (KG-16)

The same flow with `microsoft` in place of `google`. It is set up, or left
out, on its own: with no client id or no secret, connecting answers 503
`calendar_not_configured` and the app offers Google alone.

To turn it on for an environment, the owner:

1. In the **Microsoft Entra admin center**, App registrations, New
   registration (one per environment):
   - supported accounts: *any organizational directory and personal Microsoft
     accounts* (Keeper signs in through the `common` endpoint);
   - redirect URI, platform **Web**:
     `{CALENDAR_OAUTH_REDIRECT_BASE_URL}/ingress/calendar/microsoft/callback`
     (stage: `https://keeper-api-edge-stage.cookpool.workers.dev/ingress/calendar/microsoft/callback`,
     prod: `https://keeper-api-edge-prod.cookpool.workers.dev/ingress/calendar/microsoft/callback`);
   - API permissions, Microsoft Graph, **delegated**: `Calendars.Read` and
     `offline_access`, nothing else (the default `User.Read` can go);
   - Certificates & secrets: a new client secret. It expires (24 months at
     most); once it has, Meetings and Home tell every member that Keeper
     can't read Microsoft 365 right now, and this Worker logs
     `calendar.token.failed` with `invalid_client`, until it is replaced.
2. Puts the *Application (client) ID* in `MICROSOFT_CALENDAR_CLIENT_ID` in
   `wrangler.template.jsonc` (public, not a secret).
3. Sets the secret's **value** (not its id) as the runtime secret
   `MICROSOFT_CALENDAR_CLIENT_SECRET`, as above. `SECRET_ENCRYPTION_KEY` and
   `INTEGRATIONS_STATE_SECRET` are shared with Google. Then redeploys.

Some organizations let nobody consent for themselves: their administrator has
to approve the app first, and until the publisher is verified Microsoft may
ask for that of every work account.

Microsoft answers a new refresh token with every refresh; the Worker stores
it over the old one. Disconnecting deletes the member's row; Microsoft offers
an app with this permission no way to end its own grant, so the app tells the
member they can remove Keeper in their Microsoft account.

### Both

Rotating `SECRET_ENCRYPTION_KEY` makes every stored token unreadable: the
app then asks each member to reconnect (`problems: [{reason: "reconnect"}]`).
Disconnecting deletes the member's row and revokes the token at Google,
unless the same Google account is still connected in another workspace or
row (revocation ends the whole grant to the client, sign-in included).
Stage and prod keep separate databases, so a disconnect in one can still end
the other's grant: a separate OAuth client per environment avoids that.
Rows are not yet removed when a member leaves a workspace (a follow-up);
pending rows of abandoned connect windows are swept on the next connect.

## The GitHub App install (KU-9)

`installation_id` in GitHub's install redirect is a query parameter anyone can
write, and the redirect says nothing about who is in the browser. So the flow
binds an installation only for the member who started it, and only if the
GitHub account that authorized during the install can access it:

1. The app calls `…/integrations/github/connect` with its own origin
   (`appOrigin`, one of `CALENDAR_APP_ORIGINS`) and opens the returned
   `installUrl`.
2. GitHub returns the browser to `/ingress/github/setup` with
   `installation_id`, `code` and `state`. It stores nothing: a valid, unused
   state is redirected to
   `{app origin}/integrations/github/connected#org=…&installation_id=…&code=…&state=…`;
   anything else records the installation as orphaned (never bound).
3. That page, signed in, calls `…/integrations/github/preview` (only the
   member who started the flow may; it uses nothing up) and shows the GitHub
   account it is about to connect. On **Connect** it calls
   `…/integrations/github/complete`, which consumes the state only for the
   caller's own pending connection in that workspace, exchanges `code` for a
   GitHub user token, checks the installation is in `GET /user/installations`
   and that the user owns its account (the account itself, or an active admin
   of the organization via `GET /user/memberships/orgs/{org}`), revokes the
   token, and binds. An installation already bound to a connection is never
   re-bound (409); revoking a connection releases its installation.

To turn it on for an environment, besides the App's id, slug, key and webhook
secret:

- In the GitHub App's settings, turn on **Request user authorization (OAuth)
  during installation**, and set its **Callback URL** to
  `{api edge}/ingress/github/setup`. Without it GitHub sends no `code` and
  every connect ends "GitHub did not confirm who installed the app".
- Give the App the organization permission **Members: Read-only**: the
  admin check reads the installer's org membership with their user token,
  and without it every organization connect is refused.
- `GITHUB_APP_CLIENT_ID` (a var) and `GITHUB_APP_CLIENT_SECRET` (a runtime
  secret) are the App's own OAuth client. Connect answers 412
  `github_app_registration` until both are set.

Known limit: GitHub cannot bind its user authorization to Keeper's browser
(no PKCE in the install flow). Someone holding a member's install link can
install the App on an account they own and send the member a connected-page
link with their own code; the page then shows that account and connects it
only if the member clicks Connect. The confirmation is the defence there, not
the server.

## A member's own mail, to send with (keeper-followup KX-3)

**Off.** While `GOOGLE_MAIL_CLIENT_ID` and `MICROSOFT_MAIL_CLIENT_ID` are empty
in `wrangler.template.jsonc`, no one is offered it: `GET …/integrations/mail`
answers `available: []`, and the app shows Copy and Open in mail app alone.

A member connects Gmail or Outlook the first time they press Send on a
follow-up. The flow is the calendar's, with a consent, a row
(`integrations_mail_accounts`) and tokens of its own. Google is asked for
`openid email https://www.googleapis.com/auth/gmail.send`, Microsoft for
`openid email profile offline_access Mail.Send`: the first words say whose
address it is, and nothing here can read mail. meetings-worker calls
`/v1/internal/mail/send` over its binding when Send is pressed; the edge has no
route to it.

**To turn it on**, an owner of the Google Cloud project and of the Entra app:

1. Google: an OAuth client with the redirect
   `{CALENDAR_OAUTH_REDIRECT_BASE_URL}/ingress/mail/google/callback`, the Gmail
   API on, and the scope `gmail.send` on the consent screen. It is a sensitive
   scope: Google verifies the app before anyone but its test users can agree to
   it (risk KX-A; in one submission with the calendar's scope).
2. Microsoft: an app registration with the redirect
   `…/ingress/mail/microsoft/callback` and the delegated permission `Mail.Send`.
   Some tenants want an administrator's approval.
3. The ids in `wrangler.template.jsonc`, and the secrets
   `GOOGLE_MAIL_CLIENT_SECRET` and `MICROSOFT_MAIL_CLIENT_SECRET` with
   `orun secrets set <KEY> --org <workspace> --env <env>`.

**One client or two.** It may be the calendar's client. But Google ends all an
account allowed a project's clients at once, so while a member has both,
disconnecting the one deletes Keeper's tokens and leaves the permission at
Google, which the app then says. The code takes two client ids that begin with
the same project number for the same project. Microsoft's tokens carry whatever the account ever allowed the
registration. A client of its own, in a project of its own, has neither trouble.

**Before Outlook is turned on**, try it with a real tenant: the address shown is
the name the member signs in with, and the message names it as its sender, so
that Graph should refuse it where the mailbox has another one. That is not
checked against Microsoft.

**When a send is `unknown`**, the provider did not answer, and Keeper does not
try again. The member looks in their Sent and says. Nothing of a message, nor
whom it was to, is in a log: `calendar.token.failed` with provider
`mail-google` or `mail-microsoft` is the only line.
