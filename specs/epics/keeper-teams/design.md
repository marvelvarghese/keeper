# keeper-teams — design

Baseline rules hold: UUID `TEXT` ids shown as `<prefix>_<32hex>`, ISO `TEXT`
timestamps, re-runnable statements, no triggers, no cross-context foreign keys,
every query scoped by `org_id`. Tables keep their context's prefix
(`membership_`, `identity_`) and Keeper's own use `kp_`. Migrations take the
next free number in tens at landing.

## 1. Teamspaces

### 1.1 What a teamspace is

A teamspace is a row of the baseline's `projects_projects` (`040_projects_core`:
`id, org_id, name, slug, status active|archived`), addressed as `prj_<32hex>`.
Its members are rows of `membership_role_assignments` with
`scope_kind = 'project'` and `scope_ref` = the project id, with the roles the
baseline already has: `project_admin` (teamspace owner), `project_builder`
(member), `project_viewer` (can read only). The policy engine already evaluates
project-scoped facts (`PROJECT_ROLE_PERMISSIONS` in
`packages/policy-engine/src/index.ts`), and membership-worker's
authorization-context already returns them. Keeper's settings for a teamspace
are its own table in pages-worker:

```
kp_teamspaces
  project_id     text        prj_… PRIMARY KEY
  org_id         text
  icon           text        emoji or file_…
  access         text        open | closed | private
  default_role   text        project_builder | project_viewer   what joining an open teamspace gives
  position       text        fractional index in the sidebar
  created_by     text
  created_at     text
  updated_at     text
  archived_at    text        mirrors the project's archive
  INDEX (org_id, position)
```

`kp_pages` gains `teamspace_id TEXT` (the project's UUID, null for the
workspace section). Every page carries it, not only top-level pages, so tree,
search and MCP list queries filter with one column; a move across teamspaces
rewrites it for the moved subtree in the same batch as the move. The sibling
uniqueness index from `200_pages_core`,
`kp_pages_org_parent_position_uidx (org_id, COALESCE(parent_id,''), position)`,
would make top-level positions collide across teamspaces, so the KT-2
migration drops it (`DROP INDEX IF EXISTS`) and creates
`kp_pages_org_space_parent_position_uidx (org_id, COALESCE(teamspace_id,''), COALESCE(parent_id,''), position)`.
Existing pages keep `teamspace_id = NULL` and stay where they are, in the
workspace section.

**Rejected:** a teamspace table of Keeper's own with its own membership
(it would duplicate what project-scoped roles already do and leave the
baseline's model with no use); teamspaces as top-level pages with grants (a
page cannot carry a default role for joiners or an open/closed directory, and
the sidebar sections would be guessed from grants).

**The project limit.** The baseline's `free` plan caps `limit.projects` at 3
(`apps/billing-worker/src/plan-catalog.ts`), and projects-worker checks it.
KT-1 raises `free`'s `limit.projects` to unlimited (`limitValue: null`; the
catalog's no-regress rule allows raising) and ships a data migration that
updates the materialized `billing_entitlements` rows for `limit.projects` of
every org on `free`, because, as the catalog's comment says, existing orgs keep
their rows until a plan is assigned again.

### 1.2 Access: how teamspaces compose with keeper-sharing

keeper-sharing (KS) has one function that computes a page's effective access
from the nearest ancestor with its own grants (a page inherits or is
restricted; there are no deny entries; risk KP-L), with the `workspace`
principal as the base at the top of the tree. KT changes only the base:

| The page's root is in | Base access at the root, before any page grant |
|---|---|
| the workspace section (`teamspace_id` null) | KS's `workspace` principal, unchanged |
| an **open** teamspace | its members by role; every other workspace member at `view` (they can read and join) |
| a **closed** teamspace | its members by role; nobody else (the teamspace's name shows in the directory) |
| a **private** teamspace | its members by role; nobody else, and it is absent from the directory |

Role to access: `project_admin` → `full`, `project_builder` → `edit`,
`project_viewer` → `view`. Then KS's rules apply unchanged inside the
teamspace: a page grant adds a person, guest, group (§2) or link; restricting
a page cuts it off from the base. A guest is never a teamspace member; a guest
reaches a teamspace page only by a page grant.

Workspace owners and admins can see every teamspace in Settings, change its
settings and members, and archive it, but they do not read a private
teamspace's pages unless they add themselves, which is an audited event
(`teamspace.member.added` with the actor). Notion works the same way.

The function lives where KS put it (pages-worker); KT adds the teamspace facts
to its input. Those facts come from the authorization context pages-worker
already fetches per request (`fetchAuthorizationContext` in
`apps/pages-worker/src/membership-client.ts`), which returns project-scoped
`MembershipFact`s, so no extra call is made.

Policy engine changes: new actions `teamspace.create`, `teamspace.manage`,
`teamspace.join`, `organization.group.read`, `organization.group.write`,
`organization.sso.manage`, `organization.scim.manage`, `organization.security.manage`
in `ALL_KNOWN_ACTIONS`; owner and admin get all; builder gets
`teamspace.create` and `teamspace.join` (unless the workspace setting limits
creation to admins, §4); `project_admin` gets `teamspace.manage`. The
exact-list tests for `viewer` and `billing_admin` in
`tests/policy-engine/src/policy-engine.test.ts` are updated, and
`apps/policy-worker/component.yaml` is touched so it redeploys (STATE §7).

### 1.3 Routes

Teamspace membership goes in membership-worker, which owns role assignments
(it has no project-member routes today):

```
GET    /v1/organizations/{org}/projects/{prj}/members           → { members: [{ subjectId, role, via: "direct" | "grp_…" }] }
PUT    /v1/organizations/{org}/projects/{prj}/members/{usr}     { role } → { member }     teamspace.manage, or self-join of an open teamspace
DELETE /v1/organizations/{org}/projects/{prj}/members/{usr}                               teamspace.manage, or self-leave
```

These patterns are added to `apps/api-edge/src/org-facade.ts` (which forwards
to membership-worker); `project-facade.ts`'s patterns are anchored and do not
match them. A teamspace's last `project_admin` cannot be removed (409).

Teamspaces themselves are created and listed through pages-worker, which
calls projects-worker and membership-worker over service bindings so the app
makes one call:

```
POST   /v1/organizations/{org}/teamspaces    { name, icon?, access, defaultRole } → { teamspace }
       1. POST projects-worker /v1/organizations/{org}/projects  (as the actor)  2. PUT the actor as project_admin
       3. insert kp_teamspaces; on a failure after step 1, archive the project
GET    /v1/organizations/{org}/teamspaces    → { teamspaces: [...] }   the caller's, plus open and closed ones as a directory
PATCH  /v1/organizations/{org}/teamspaces/{prj}   { name?, icon?, access?, defaultRole?, position? }
POST   /v1/organizations/{org}/teamspaces/{prj}/archive · /unarchive
GET    /v1/organizations/{org}/pages?parent=root&teamspace={prj|none}   KP1's list route gains the filter
PATCH  /v1/organizations/{org}/pages/{id}   { teamspaceId?: prj_… | null }   moving a top-level page between sections
```

pages-worker gains `PROJECTS_WORKER` as a service binding (and the
`dependsOn` edge; the config-worker test checks every binding is a declared
edge). New public id prefix: none; teamspaces are `prj_`.

## 2. Groups

```
membership_groups
  id            text        grp_…
  org_id        text
  name          text        unique per org, case-insensitive
  description   text
  scim_id       text        the IdP's id when SCIM manages it; null otherwise
  created_by    text
  created_at, updated_at, deleted_at

membership_group_members
  group_id      text
  org_id        text
  user_id       text        usr_… (members only; never a guest or service principal)
  added_by      text
  added_at      text
  PRIMARY KEY (group_id, user_id)
  INDEX (org_id, user_id)

membership_group_project_roles     a group as a teamspace member
  group_id      text
  org_id        text
  project_id    text
  role          text        project_admin | project_builder | project_viewer
  PRIMARY KEY (group_id, project_id)
```

A third table rather than a `membership_role_assignments` row with a group
subject, because that table's `subject_type CHECK (… IN ('user','service_principal'))`
cannot be extended without a rebuild.

The internal authorization-context answer
(`POST /v1/internal/membership/authorization-context`) gains `groups: string[]`
(the caller's `grp_` ids) and, for each group project role, a project-scoped
`MembershipFact` as if assigned directly. Existing callers ignore the new
field. KS's grant principal set gains `grp_…`: a grant to a group applies to
each of its members, read from `groups` in the context, so leaving the group
ends the access on the next request.

```
GET/POST        /v1/organizations/{org}/groups
GET/PATCH/DELETE /v1/organizations/{org}/groups/{grp}
PUT/DELETE      /v1/organizations/{org}/groups/{grp}/members/{usr}
PUT/DELETE      /v1/organizations/{org}/projects/{prj}/groups/{grp}     { role }
```

`organization.group.read` for every member (so the share dialog can offer
groups), `organization.group.write` for owners and admins. A group managed by
SCIM is read-only in the app.

## 3. The audit log screen

The baseline route exists: `GET /v1/organizations/{org}/audit` (events-worker,
filters `actorId actorType subjectKind subjectId eventType from to category`,
cursor), wrapped by `client.events.listAuditEntries` and `iterAuditEntries` in
`packages/sdk/src/events.ts`. The baseline's console page was deleted with the
rest of its UI (KP-R). KT adds **Settings → Audit log** for owners and admins
(`audit.read`):

- one line per entry: time (relative, absolute on hover), the actor's name
  (or the agent connection's name, or "Automation", or "SCIM"), the
  description the writer recorded, and the subject as a link when it is a page;
- filters in a row above: Person, Type (pages, sharing, members, teamspaces,
  security), date range; the list pages by cursor as you scroll;
- "Export CSV" walks `iterAuditEntries` for the current filters, up to 50,000
  rows, and downloads in the browser.

The audit log records what writers append through `appendEventWithAudit`.
Document merges are not audited (`appendPageEvent` in
`apps/pages-worker/src/handlers/shared.ts` audits tree-shaping writes only), and
the screen says nothing about it; history (keeper-collab) is where edits are.
KT adds events for its own actions: `teamspace.created|updated|archived`,
`teamspace.member.added|removed`, `group.created|updated|deleted`,
`group.member.added|removed`, `workspace.settings.updated`,
`sso.connection.created|updated|deleted`, `sso.domain.verified`,
`scim.user.provisioned|deprovisioned`.

## 4. Workspace security settings

**Settings → Security**, owners and admins (`organization.security.manage`):

| Setting | Default | Enforced by |
|---|---|---|
| Members can invite guests | on | pages-worker's share route (KS) refuses a guest grant |
| Members can publish pages to the web | on | KS's public-link route refuses; existing links keep working until an admin turns them off from the same screen ("Unpublish all", confirmed) |
| Members can export | on | keeper-release's export route |
| Who can create teamspaces | members | `POST /teamspaces` |
| Allowed email domains (auto-join) | none | identity-worker's first sign-in (§5.2) |
| Require SSO for verified domains | off | identity-worker's login start (§5.3) |

Stored in pages-worker as one row per workspace:

```
kp_workspace_settings
  org_id              text PRIMARY KEY
  guests_allowed      integer   1
  publish_allowed     integer   1
  export_allowed      integer   1
  teamspace_creation  text      members | admins
  updated_by, updated_at
```

…read in the same request by the routes that enforce them. The two
identity settings live with the domains in identity-worker (§5).

**Rejected:** config-worker's org settings. They have no internal read path,
reading them needs `organization.config.read`, which not every member has, and
every share or publish would add a worker hop for a value that changes a few
times a year.

## 5. Single sign-on

### 5.1 Verified domains

```
identity_org_domains
  id               text      dom_…
  org_id           text
  domain           text      lower-case, unique across all orgs once verified
  token            text      the TXT record value, keeper-verify=<random>
  verified_at      text
  auto_join        integer   members with a verified email here may join without an invite
  require_sso      integer
  created_by, created_at
```

`POST /v1/organizations/{org}/domains { domain }` → the TXT value;
`POST …/domains/{dom}/verify` resolves `_keeper.<domain>` TXT over DNS-over-HTTPS
(`https://cloudflare-dns.com/dns-query`, a fixed host) and sets `verified_at`.
A domain verified by one org cannot be verified by another (409). Public mail
domains (gmail.com and a list of others) are refused.

### 5.2 Auto-join

identity-worker's first-sign-in path (`src/first-workspace.ts`, which today
decides whether a new account gets "<name>'s workspace") checks the email's
domain against verified `auto_join` domains and, if one matches, adds the
person to that workspace as `viewer` or `builder` (a per-domain choice) through
membership-worker instead of creating a personal workspace. Existing users see
"Join <workspace>" in the workspace switcher's menu.

### 5.3 Connections

```
identity_sso_connections
  id                   text   sso_…
  org_id               text
  protocol             text   oidc | saml
  name                 text   "Okta", "Entra ID"
  -- oidc
  issuer               text
  client_id            text
  client_secret_enc    text   encrypted with SSO_ENCRYPTION_KEY (AES-GCM), never returned
  -- saml
  idp_entity_id        text
  idp_sso_url          text
  idp_certificates     text   JSON array of PEM, more than one during rotation
  -- both
  default_role         text   viewer | builder
  status               text   draft | active | disabled
  created_by, created_at, updated_at
```

**Routes** (identity-worker; admin ones through a new pattern in the edge's
org-facade, sign-in ones through the existing auth-facade under `/v1/auth/`):

```
GET/POST        /v1/organizations/{org}/sso/connections
GET/PATCH/DELETE /v1/organizations/{org}/sso/connections/{sso}
POST   /v1/auth/sso/start                    { email } → { redirectUrl } | { sso: false }
GET    /v1/auth/sso/oidc/{sso}/callback      code + state → session → 302 to the app's /auth/callback#token=…
GET    /v1/auth/sso/saml/{sso}/metadata      SP metadata XML (entity id, ACS URL, no signing)
POST   /v1/auth/sso/saml/{sso}/acs           the IdP's form post of SAMLResponse → session → 302 as above
```

The session handed back is the baseline's `sps_ses_…`, delivered the way the
OAuth callbacks already deliver it (the token in the URL fragment of the app's
`/auth/callback`, handled by `src/components/auth/oauth-callback.tsx`). OIDC
reuses the state, PKCE and cookie code in `apps/identity-worker/src/oauth/`
(`state.ts`, `cookies.ts`), with the issuer's discovery document fetched from
the configured issuer (the one admin-supplied host the worker calls).

**SAML.** Signature checking is the dangerous part (signature wrapping, XML
canonicalisation). Keeper does not write its own: KT-6 spikes
`@node-saml/node-saml` (with `xml-crypto` and `@xmldom/xmldom`) under
`nodejs_compat` in identity-worker. Rules: SP-initiated only (an
IdP-initiated response is refused: no `InResponseTo` we issued), the response
and the assertion must be signed with a configured certificate, `Audience`
and `Recipient` must match, `NotOnOrAfter` with 2 minutes of skew, the
`InResponseTo` request id is single-use (stored in KV the way OAuth state is),
and the NameID must be an email at one of the org's verified domains. If the
spike fails, SAML waits and OIDC ships alone (risk KT-B); Okta, Entra ID and
Google Workspace all speak OIDC.

**Sign-in flow in the app.** `/login` keeps the email field. After Continue,
the app calls `POST /v1/auth/sso/start`; if the email's domain has an active
connection it redirects there ("Continue with Okta" for a moment), otherwise
the email code flow continues as now. With `require_sso` on, `login/start`
refuses a code for that domain (`403 sso_required`) so the only way in is the
IdP. Enforcement is at sign-in by domain; it does not end existing sessions
(an admin can, from the member list, with "Sign out everywhere").

**JIT.** The first SSO sign-in of an unknown email creates the user (as the
email code flow does) and adds them to the org at the connection's
`default_role`.

**Rejected:** a broker such as WorkOS or Auth0 (a monthly cost per
connection, a third party in the sign-in path, and another account the owner
must hold); a SAML verifier of Keeper's own (XML signature verification is
where SAML implementations get broken).

## 6. SCIM 2.0 provisioning

**Door.** A new edge facade `apps/api-edge/src/scim-facade.ts` for
`/scim/v2/{org}/Users[/{id}]`, `/scim/v2/{org}/Groups[/{id}]`,
`/scim/v2/{org}/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas`, with its
own `RouteFamily` `scim` (identity 300 / org 600 a minute: IdPs push in
bursts). It authenticates a SCIM bearer token through identity-worker's
`/v1/auth/resolve`, which learns the token type:

```
identity_scim_tokens
  id           text   scim_…
  org_id       text
  token_hash   text   SHA-256; the token (scim_<64 hex>) is shown once
  label        text
  last_used_at, created_by, created_at, revoked_at
```

…and resolves to a `subjectType: "scim"` actor whose only permission is SCIM
for its org. Every other facade refuses a `scim` actor (a test asserts it), and
a SCIM token is never accepted by `/v1/organizations/…` routes. Rejected:
using an API key (it would carry page access; a SCIM token must not read
pages, and an API key must not create users).

**Users** (identity-worker, `src/scim/users.ts`): `POST` creates or links the
user by email and adds an org membership at the SSO connection's default role;
`GET` with `filter=userName eq "…"`; `PATCH` `active=false` removes the org
membership through membership-worker, revokes the user's sessions
(`identity_sessions.revoked_at`), and evicts nothing else (their pages stay,
attributed to them); `DELETE` does the same. A user who belongs to other orgs
keeps those memberships.

**Groups** (membership-worker, `src/handlers/scim-groups.ts`): map to
`membership_groups` with `scim_id`; `PATCH` add and remove members. A group
pushed by SCIM can then be a teamspace member (§2).

Settings → Security → "SCIM provisioning": create a token (shown once), the
base URL to paste into the IdP, last used, revoke.

## 7. Plans and billing (only if the owner turns billing on)

Billing stays off (keeper-core §8). The baseline's billing-worker has a plan
catalog (`plan-catalog.ts`), entitlements and a Polar adapter. If the owner
turns it on, the Keeper mapping would be: Free (today's limits), Plus
(unlimited history, more guests), Business (SSO, SCIM, audit log export).
KT reads entitlements through billing-worker's existing check
(`POST /v1/internal/billing/entitlements/check`, allow-listed callers in
`apps/billing-worker/src/router.ts`) for `feature.sso`, `feature.scim` and
`feature.audit_export`, and while billing is off every check is skipped. No
task in this epic builds plans; the risk entry KT-H records the decision as
the owner's.

## 8. App surfaces

- **Sidebar**: under Favorites, one section per teamspace the person belongs
  to (label = teamspace icon and name, 12px secondary, a + and a "…" on
  hover: Settings, Members, Leave), each with its tree; then "Workspace" for
  the null-teamspace pages if any exist. A "Teamspaces" row opens the
  directory (open and closed teamspaces with Join, Request is out of scope:
  closed shows "Ask an owner").
- **Teamspace settings** dialog: name, icon, access (Open, Closed, Private),
  default role, members with role selects and Add (people or groups),
  Archive.
- **Move to**: the page "…" menu's Move to lists teamspaces as top-level
  targets.
- **Settings** gains sections (owners and admins only, hidden otherwise):
  Teamspaces (list, create, manage any), Groups, Audit log, Security
  (settings, domains, SSO connections, SCIM). `SETTINGS_SECTIONS` in
  `apps/web-console-next/src/lib/settings-link.ts` gains `teamspaces`,
  `groups`, `audit`, `security`.
- **Share dialog** (KS) offers groups by name next to people.

## 9. MCP

`list_pages` and `search` respect teamspaces through the same access function.
`whoami` lists the member's teamspaces. `create_page` takes an optional
`teamspace` (name or id). No new tools.

## 10. Events, secrets, resources

Events in §3. New runtime secret on identity-worker: `SSO_ENCRYPTION_KEY`
(generated in `preDeployCommand` if absent, the pattern config-worker uses
for `SECRET_ENCRYPTION_KEY`). SAML request ids use the existing OAuth state
store. No new Cloudflare resource.

## 11. Parity row

From `parity-check.md`: **42** (teamspaces, groups, SAML, SCIM), plus the
audit log screen named in keeper-core §6.

## 12. Out of scope

- Requests to join a closed teamspace, teamspace-level guests, moving pages
  between workspaces.
- Per-teamspace security settings (they are workspace-wide).
- IdP-initiated SAML, SAML encryption of assertions, SCIM for guests.
- Audit log streaming to a SIEM (outbound webhooks in keeper-automation
  deliver the same events).
- Data retention policies, legal hold, admin content search.
- Plans and payment (§7).
