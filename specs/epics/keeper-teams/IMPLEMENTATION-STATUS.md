# keeper-teams (KT) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KT1 — teamspaces | KT-1, KT-2 and KT-3 merged | [#170](https://github.com/marvelvarghese/keeper/pull/170), [#174](https://github.com/marvelvarghese/keeper/pull/174), [#177](https://github.com/marvelvarghese/keeper/pull/177) |
| KT2 — groups, audit log and admin settings | KT-4 and KT-5 merged | [#179](https://github.com/marvelvarghese/keeper/pull/179), [#183](https://github.com/marvelvarghese/keeper/pull/183) |
| KT3 — single sign-on and provisioning | KT-6 and KT-7 merged | [#186](https://github.com/marvelvarghese/keeper/pull/186), [#208](https://github.com/marvelvarghese/keeper/pull/208) |

## Departures from the design

### KT-1

- **Joining is pages-worker's to allow.** The design let the public `PUT`
  accept a self-join of an open teamspace. Only pages-worker knows whether a
  teamspace is open, so the public route takes `teamspace.manage` alone, and
  pages-worker uses an internal route
  (`PUT /v1/internal/membership/project-members`) for a new teamspace's owner
  and for joining (KT-2).
- **Viewers do not join.** Joining may give edit, which would raise what the
  workspace gave them; an owner can still add them.
- **Every plan is unlimited, not only free.** With `free` at unlimited, the
  baseline's 25 and 100 for the paid tiers would have been a downgrade.
  Migration 470 raises every plan-derived row; an operator's override stays.
- **API keys never change people**, the rule sharing already follows.
- **`project_admin` no longer makes API keys.** The baseline let it create,
  list and revoke keys scoped to its project. Any builder now becomes one by
  making a teamspace, and a key outlives the person who made it, so keys stay
  with the workspace's owners and admins. Nobody held the role before this.
- **Removing someone from the workspace can leave a teamspace without an
  owner.** Refusing would hold up offboarding (and SCIM, KT-7). The answer and
  the audit entry name the teamspace; an owner or admin gives it a new owner.

### KT-2

- **A teamspace's name and its archive date are in `kp_teamspaces`**, not on
  the project. Every member can list projects through the baseline's routes, so
  a private teamspace's project is just called "Teamspace".
- **`POST …/teamspaces/{prj}/join`** is a route of its own; the design had the
  person `PUT` themselves (see KT-1).
- **membership-worker calls pages-worker** after a teamspace's people change,
  a second edge between the two (acknowledged in the config-worker test), so
  live rooms close at once for whoever lost access.
- **Meeting lists follow page access.** They used to show every meeting of the
  workspace, titles included, also those in restricted pages. The list, the
  calendar lookup and the day now ask pages-worker which pages the caller can
  open; a page of the list may be short, and if pages-worker is down the list
  is 503.
- **`create_page` takes `teamspaceId`**, an id only (the design: "name or id"):
  a name can match two teamspaces. `whoami` gives the ids.
- **Imports and templates used at the top level land in the workspace's
  section.** They can be moved.
- **Moderating comments stays the workspace's owners' and admins'**, and only
  on pages they can open.

### KT-3

- **"All pages", "Teamspaces" and "Trash" sit together under the sections.**
  "All pages" was under the one tree; with several trees it belongs to none.
- **"Workspace" is called "Pages" until the person is in a teamspace**, so a
  workspace without teamspaces looks as it did. Once they are in one, it is
  shown only while it holds pages; a new note, or Move to, brings it back.
- **Move to is a dialog, not a submenu**, so it is the same on a phone. It
  offers the tops of sections, not other pages (dragging nests).
- **What joining gives is shown for an open teamspace only**: nobody joins
  the others.
- **Opening a teamspace to everyone, removing someone and archiving ask first.**
- **"New teamspace" is in the directory and in Settings.** The design put it
  in Settings only, which members do not see, though they may make them.
- **Templates make pages in the workspace's own section.** `POST
  …/templates/{id}/use` takes a parent page, not a teamspace; a teamspace's +
  makes an empty page.

### KT-4

- **A group's role in a teamspace has routes of its own**
  (`PUT`/`DELETE …/projects/{prj}/groups/{grp}`), for whoever manages the
  teamspace, as with its people. The list of a teamspace's people names the
  groups, whoever is in through one (`via: grp_…`), and what a group adds to
  someone's own role (`alsoVia`).
- **A group is never a teamspace's last owner**, and a group with full access
  does not free a restricted page of its last person: anyone who edits the
  group could empty it. A page such a group can still open is not reclaimable.
- **Someone in a teamspace only through a group cannot be removed there, or
  leave** (409 `through_group`): that is a change to the group.
- **Group answers and `group.*` events never name the teamspaces or pages a
  group was given.** Every member reads groups; not every member may know that
  a private teamspace exists. Each teamspace's own history says when a group
  joined, changed or left it, a group's deletion included.
- **An owner or admin of the workspace can add themselves to a group and so
  open what it was given.** It follows from who edits groups. The audit entry
  is `group.member.added`; it does not say which teamspace that opened.
- **Agents do not share with groups** (`share_page` refuses one), and API keys
  are in none and change none.
- **Limits**: 500 groups a workspace, 2,000 people a group. Names are unique
  whatever their case, in any script (`name_key`).

### KT-5

- **The switches bind everyone, owners and admins too.** They change the
  setting to act; that leaves an audit entry.
- **A form's public link counts as publishing**: refused when publishing is
  off, and revoked by "Unpublish all".
- **With guests off, a guest on a page can be given less, or removed, not
  more.** With publishing off, a link there cannot be opened to search
  engines, and can be closed to them.
- **"Unpublish all" writes one `workspace.unpublished` entry with the counts**,
  not one a page.
- **Entries about a page under a restriction carry no title**, as those of a
  closed teamspace already did: a restricted page is not an owner's to read,
  and now there is a screen that shows them. What was written before the page
  was restricted, or before KT-5, keeps its words.
- **The Type filter is a `kind` of events-worker's** (pages, sharing, members,
  teamspaces, security): the stored categories do not match the design's
  types. The task's `affects` gained events-worker.
- **Names of agents and API keys come from their own lists**, revoked ones
  included; api-edge adds only people's names. Someone identity no longer
  knows is "Someone who left".
- **The export walks pages itself, up to 50,000 entries.** The SDK's
  `iterAuditEntries` cannot go on after a 429, which a long export meets at
  120 requests a minute.
- **Webhook deliveries are not under Security**; they have their own log.

### KT-6

- **Owners change connections; admins see them.** The design let both. Whoever
  sets the provider can sign in as anyone at the workspace's domains, owners
  included, so an admin could have made themselves an owner. Domains stay with
  both.
- **There is a step on the API's host between `start` and the provider**
  (`GET /v1/auth/sso/{sso}/begin?ticket=…`). The app and the API are on
  different sites, so `start` cannot set the cookie that ties a sign-in to the
  browser that began it. Without one, a link could sign somebody in as someone
  else.
- **One-time keys are in D1, not KV.** KV can answer the same key twice.
- **A connection is made as a draft**, with a name and a protocol, so that it
  has an address to enter at the provider before the provider's details exist.
- **One connection is active at a time**, for all the workspace's domains.
- **Requiring single sign-on needs a connection somebody has signed in
  through** since its settings last changed, so a workspace cannot lock itself
  out with settings that never worked.
- **An OpenID provider must say `email_verified`**, or an owner must turn on
  "Trust emails it doesn't confirm" (Entra ID needs it).
- **A verified domain can stop being verified** when its record is gone; the
  design verified once.
- **`SSO_ENCRYPTION_KEY` is the owner's to store.** Until then OpenID Connect
  connections cannot be made (`oidcAvailable: false`); SAML ones can.
- **After a failed provider sign-in the app offers an email code**, unless the
  workspace requires its provider.
- **Joining by domain** is not offered where the workspace requires single
  sign-on (the provider lets people in), does not bring back a removed member,
  and stops at the plan's member limit. A new person joins at sign-up; someone
  who already has a workspace gets "Join …" in the switcher.
- **A subdomain is a domain of its own**: verifying `acme.com` says nothing of
  `eu.acme.com`.

### KT-7

- **No `scim.user.provisioned` or `scim.user.deprovisioned` events.** The audit
  log has `membership.joined` and `membership.removed` with SCIM as the actor,
  so that everything that filters by membership sees them.
  `scim.user.linked` says that the provider looks after somebody already here
  from now on, `scim.user.added` that it added somebody who is turned off, and
  `scim.user.signed_out` that a person's sessions were ended.
- **The edge asks a route of its own whose a token is**
  (`POST /v1/internal/scim/resolve`), not `/v1/auth/resolve`: no other facade
  can then come to accept one by mistake.
- **A second rate family, `scim_ip`**, counts by address before the token is
  looked up; the design had `scim` alone.
- **Sessions end only while the person's email is at a domain the workspace has
  verified.** Otherwise a workspace could sign out people who are not its own.
- **An email (`userName`) cannot be changed over SCIM** (400 `mutability`), and a
  name only applies to an account SCIM makes: it is the person's afterwards.
  Somebody whose address changes at the provider is refused at each of its syncs
  until they are added anew. Turning them off works all the same.
- **A person who is reactivated** comes back at the role someone new gets. They
  keep their place in the provider's groups while they are off, which gives
  them nothing until they are back. Somebody an admin removed has left those
  groups too, until the provider sends them again.
- **People in a pushed group who have never been in the workspace** are left
  out, not refused.
- **API keys stop working when whoever made them leaves** (the owner's
  decision, 2026-12-23), and so do the keys made with these; they stay revoked if
  the person comes back. Keys of people who left before that go on, until their
  provider turns them off once more; Settings points out those they made
  themselves.
- **SCIM tokens go on working**: they are the workspace's, and provisioning
  must not stop with an admin. So somebody who kept one can let themselves back
  in. Settings says who made each, and when that person has left, asks for it to
  be replaced.
- **At most five tokens** a workspace.
- **A signed-out session can work for up to 30 seconds more**, as long as the
  edge keeps what it knows of one.

## KT-1 — as built

- `packages/db/src/membership/project-members.ts` keeps one role a person and
  one owner a teamspace inside its SQL (one batch), so two changes at once
  cannot both pass. Only `user` rows count: a project-scoped API key is not a
  member and not an owner.
- A project nobody has ever held a role in answers 404: a teamspace always
  gets its owner as it is made.
- Tests: `tests/membership-worker/src/project-members.test.ts` runs the real
  router, SQL and policy engine on SQLite.
- Independent review (4 medium, 6 low, none high), each fixed with a test that
  failed before: joining could lower an existing role (now insert-only, and
  creating is its own mode); an audit entry could be lost while the change
  stood (now one batch); an owner leaving the workspace orphaned a teamspace
  in silence; a project-scoped key could read a teamspace's people; the Solo
  profile left the routes reachable.
- Left as they are: a project made before KT-1 is not a teamspace (404) and
  nothing adopts one; the internal route trusts pages-worker for the project's
  existence; a plan assigned by the old billing-worker in the minutes between
  migration 470 and its deploy would write the old `limit.projects`
  (`source = 'plan'` and a value set is how to find one).

## KT-2 — as built

- One place decides: `sectionBase` in `apps/pages-worker/src/access.ts`. Every
  list, search and route already went through that module (KS).
- A subtree is in one section. A move writes `teamspace_id` on all of it in one
  batch, guarded by the section it was read in, so a race answers 409. Were a
  chain ever to hold two sections, the lower base counts.
- If creating a teamspace fails after its project is made and archiving the
  project fails too, an empty project named "Teamspace" stays behind, with no
  teamspace and no pages.

### Independent review of KT-2

2 high, 3 medium, 7 low. Each of the first five has a test that failed on the
code before its fix.

| Finding | What was done |
|---|---|
| High: a database row could be moved to another section, or detached and left behind when its database went private; the database's queries and the row's page then answered to different people | A row stays in its database (422). A move takes rows by `database_id` too, one detached earlier included, and needs full access on them |
| High: nothing made the Worker's deploy wait for migration 490, and until it ran every page would answer 404, on which a live room drops unsaved edits | `db-migrate` is an enforced dependency of pages-worker (checked in the plan of a push to main: before, no path to it in stage or prod). An access question the database cannot answer is 503, and a reminder due then is tried again instead of cancelled |
| Medium: view access to a page was enough to record into, stop, attach or enhance its meeting | Meeting writes need edit on the page; 503 when pages-worker cannot say |
| Medium: a list rollup showed a private teamspace's row values to everyone who opens the reading database | Rows of a closed or private teamspace are left out of `show_original` and `show_unique` outside it. A move between sections, or a change of access mode, empties those values and computes them again |
| Medium: page titles of private teamspaces reached workspace owners through the audit log, and webhooks | Events about a page, file, comment or export in a closed or private teamspace carry ids and no words of the page |
| Low: one change of people could ask up to 20,000 rooms to check again | At most 400 in one request; the rest check within five minutes |
| Low: migration 490 cannot be run again after failing half way | The recovery is written in the file |

Left as they are, on purpose or for later:

- Count rollups (`count`, `sum` and the like) still include rows the reader
  cannot open: risk KA-F, accepted in keeper-databases-plus.
- Any member can list projects, so can count private teamspaces ("Teamspace",
  an id and a date, no name).
- `DELETE …/projects/{prj}` archives the project and not the teamspace's row.
  Access does not change; the app does not call it.
- A page restricted in the instant between the check of a subtree and its move
  goes along. The sections stay consistent.
- The inbox's unread count includes items on pages the person can no longer
  open; the list does not. It was so before KT-2.
- An outage of membership-worker or policy-worker still reads as "no access".
  It was so before KT-2. (KT-4: an outage of membership-worker is 503 now.)

## KT-3 — as built

- `apps/web-console-next/src/components/teamspaces/`: the hooks, the directory,
  the settings dialog, "New teamspace" and Move to. The rules they show are in
  `src/lib/teamspaces.ts`. Settings → Teamspaces (owners and admins) is
  `components/settings/teamspaces-section.tsx`.
- **The tree's cache has one top-level list per section** (`"root"`,
  `"root:prj_…"`). The outbox's create and move carry `teamspaceId`, so both
  work offline; the cache moves a page's loaded descendants with it, and puts
  them back when the server refuses.
- Changes to a teamspace or its people are online only and shown after the
  server's yes. Each one asks again for everything about pages, because who
  reads what may have changed.
- **Checked** in a browser against a local fake of the API (light and dark,
  1211px and 375px, menus and dialogs by keyboard): the sections, joining,
  making one, adding a person, the last-owner refusal, Move to, Settings. That
  found one bug, fixed: a long name pushed Join out of the directory.
- **Not checked: stage, signed in.** The task's "verified on stage" waits for
  a person with a stage session. Dragging between sections is covered by the
  tests of `resolveDrop` and the cache, not by hand.

## KT-4 — as built

- Migration `510_membership_groups`: `membership_groups`,
  `membership_group_members`, `membership_group_project_roles`.
  `packages/db/src/membership/groups.ts` reads and changes them; every change
  is one batch with its audit entry, and is written over what its caller read.
- **What a group gives is computed, never copied.** The authorization context
  carries the person's groups and adds the groups' teamspace roles to their
  own, so every Worker follows a change on the next request. In pages-worker a
  grant's principal may be `grp_…`, matched in `access.ts` and nowhere else.
- Leaving the workspace takes a person out of every group, each recorded, and
  before the membership row goes: a failure there can be tried again.
- Changes ask the live rooms of what the group was given to check again: its
  teamspaces' and the 200 last edited pages shared with it, the rest within
  five minutes.
- App: Settings → Groups (owners and admins), groups in the share dialog and
  in a teamspace's settings.
- **Checked** in a browser against a local fake of the API: the list, a
  group's settings, a teamspace's people with a group, sharing with a group.
  **Not checked: stage, signed in.**

### Independent review of KT-4

No leak between workspaces, no way in for an API key or an agent, no SQL
defect. Each finding was shown on the code before its fix and has a test,
except the deploy order, which was checked in the plan of a push to main.

| Finding | What was done |
|---|---|
| High: membership-worker could go live before its migration, and then nobody would have access to anything | `db-migrate` is an enforced dependency of membership-worker |
| Medium: a failed authorization context read as "no access", a 404 on which a live room drops unsaved edits | 503 in pages-worker |
| Medium: leaving the workspace took a person out of their groups without an audit entry | One `group.member.removed` a group, in the batch that removes them |
| Medium: deleting a group took it out of its teamspaces and no teamspace's history said so | One `teamspace.member.removed` a teamspace, in the same batch |
| Low: of two changes at once to a group, one was lost | A change is written only over what was read, and tried again |
| Low: a person's own lower role hid what a group gave them; removing them seemed to work and changed nothing | `alsoVia` in the list; the app says so on the line and before removing |
| Low: a removal that failed half way left group rows that could not be cleared | Groups go first |
| Low: names were case-insensitive in ASCII only | `name_key` |
| Low: checking one group read every group | The groups asked about only, however many |

## KT-5 — as built

- Migration `550_pages_workspace_settings`: `kp_workspace_settings`, and
  indexes to count and remove a workspace's public links. A change to a
  setting and its audit entry are one batch.
- A setting is asked after the access checks, so its 403 reaches only people
  who may otherwise do the thing. One that cannot be read refuses (503).
- Turning exports off stops the export route and the agents' `export_page`.
  It does not stop reading or copying; the Security screen says so.
- App: Settings → Audit log and Settings → Security; the share dialog, Export
  and the teamspace directory say what is turned off.
- **Checked** in a browser against a local fake of the API (1211px and 375px):
  the list, filters, loading more, the switches, Unpublish all, and the Publish
  tab and Export when turned off. **Not checked: stage, signed in.**
- Left as it is: filters by person and by kind have no index of their own;
  they read the workspace's entries in date order.

### Independent review of KT-5

No high-severity finding. Each one fixed has a test that failed before.

| Finding | What was done |
|---|---|
| Medium: using a restricted template named it in the audit log | "a restricted template" |
| Medium: a page, form or guest could be let in between a setting's check and the write, and changing a link removed meanwhile made it again | The setting is a condition of each write; a link that is there is only ever updated |
| Low: the count of public links held those of trashed pages and purged databases | The count is of links that open; Unpublish all still takes the trash's; a purge takes form links |
| Low: an endpoint Keeper turned off, secrets and integrations were in no kind | In Security |
| Low: nobody could filter by a guest or someone who left | People seen in the entries can be picked |
| Low: an agent was told its connection was not authorized when the workspace had turned something off | mcp-worker passes on what the server said |
| Low: gaps in the CSV formula guard | Every cell is quoted; line feeds and full-width signs count |
| Low: support staff would have been named to a workspace | Not looked up; "Keeper support" |

Kept: the numbers in a `workspace.unpublished` entry are read just before the
links are removed, so a link made or removed at that moment can make them one
off. Not KT-5's, and listed as a follow-up: webhooks-worker's check at sending
time looks for `page_` ids where Keeper's are `pg_`
(`apps/webhooks-worker/src/delivery.ts`), so it does not cover file, comment
and import events.

## KT-6 — as built

- Migration `560_identity_sso`: `identity_org_domains` (a verified domain
  belongs to one workspace), `identity_sso_connections`, `identity_sso_once`.
- identity-worker waits for `db-migrate` before it deploys: every sign-in asks
  whether the email's domain requires single sign-on, and does not let anyone
  in when it cannot tell.
- Sizes and the SAML spike: risk KT-B.
- App: Email domains and Single sign-on in Settings → Security; `/login` goes
  to the provider after Continue; `/auth/callback` explains what went wrong;
  "Join …" in the workspace switcher.
- **Checked** against a fake provider that signs for real, over OpenID Connect
  and SAML: unsigned, one signature only, wrong key, tampered, wrapped,
  replayed, IdP-initiated, wrong audience, recipient and destination are each
  refused by a test. The SAML code was also run in workerd. The screens were
  checked in a browser against a local fake of the API (1211px and 375px, dark
  and light).
- **Not checked:** a real provider (Okta, Entra ID, Google Workspace), and
  anything on stage. That needs a domain with DNS, a provider account and
  `SSO_ENCRYPTION_KEY`, all the owner's; the contract's stage check waits for
  prod sign-in (KR-1).
- Left as it is: whoever is signed in when single sign-on becomes required
  stays signed in, up to 30 days. If the provider breaks after that, only
  someone still signed in, or an operator, can turn it off (the runbook).

### Independent review of KT-6

2 high, 4 medium, 7 low. Each one fixed has a test that failed before.

| Finding | What was done |
|---|---|
| High: a domain proved once was trusted for ever, and its real owner could not take it back | The record is looked up again about daily and lapses after three days; another workspace that proves the domain while the record is gone has it at once |
| High: joining through the provider or the domain took an invited person's role from them, and their invitation then failed | Joining uses the invitation and its role; somebody on their way to accept one is left to |
| Medium: an email the provider did not say it checked was taken, and Google personal accounts with a company address got in | `email_verified` must be true, or an owner says the provider can be trusted without it; Google must give `hd` at one of the workspace's domains |
| Medium: a link could sign somebody in to another person's account | The app takes a session only for a sign-in its own tab began; for Google and GitHub sign-in too |
| Medium: no way to an email code when the provider's own page was a dead end | "Use an email code instead" on the login screen, once this browser has been sent to a provider and not come back |
| Medium: changing a required connection could lock a domain out | Refused while a domain requires it; a further certificate is allowed |
| Low: a join that failed, or a full workspace, was silent | No session when it could not be joined; a full one is explained before the app opens |
| Low: two tabs shared one cookie | One cookie for each sign-in |
| Low: a removed member could not accept a new invitation | They can, and come back on the row they had |
| Low: the rate limit of the sign-in steps could be avoided with made-up tokens | Counted by address alone |
| Low: refused sign-ins left no trace | `sso.sign_in.failed` security events |

Kept as they are:

- A removed member can join again with another address at the domain
  (`name+x@…`) where the domain lets people join: an address is all Keeper
  knows of a person there. Turning joining off, or requiring single sign-on,
  closes it.
- Admins can stop requiring single sign-on, and remove a domain. The policy
  gives them `organization.sso.manage`, it is in the audit log, and it is the way
  out when a provider is down. Neither lets them sign in as somebody else.
- An account that exists is found by its email when its owner first comes
  through the provider. Whoever controls the domain could have an email code
  sent there just as well, and the domain is checked again each day.
- A member who accepts an invitation keeps the role they have (409).

## KT-7 — as built

- Migration `710_identity_scim`: `identity_scim_tokens` (hashed) and
  `identity_scim_users` (whom each workspace's provider looks after). Groups
  use `membership_groups.scim_id`, there since KT-4.
- Edge: `src/scim-facade.ts`, before anything else is routed, without CORS.
- Users in identity-worker, Groups in membership-worker, the protocol's own
  reading and writing in `packages/contracts/src/scim.ts`.
- App: SCIM provisioning in Settings → Security.
- **Checked** by a fake SCIM client that sends what Okta and Entra ID send,
  through the real edge, identity-worker and membership-worker on one SQLite
  (`tests/identity-worker/src/scim.test.ts`). A SCIM token is tried on every
  route of `docs/api/openapi.yaml` and on others that document leaves out, and
  every other kind of credential on every SCIM route
  (`tests/api-edge/src/scim-facade.test.ts`). The screen was checked in a
  browser against a local fake of the API (1211px and 375px).
- **Deployed** to stage and prod. Signed out, on both: a request without a token
  and one with a made-up token are 401.
- **Not checked:** a real provider, and anything signed in on stage or prod. Those need
  an owner signed in, a verified domain and a provider account. So the
  contract's stage check, parity row 42 (left unticked) and KT3's exit criteria
  wait for prod sign-in (KR-1).
- Left as it is: groups made over SCIM stay read-only in Keeper after a
  workspace stops using SCIM.
- **The suites were run by hand.** CI's job for a test component
  (`quick-check`) installs it and does not run its tests, so a green check says
  nothing of them. `tests/contracts` fails twice on `main` too: "pages
  constants" does not know of KT-5's and other later changes.

### Independent review of KT-7

Three reviews, the second and third of the fixes to the one before. Each finding fixed has a
test that failed before, in `tests/identity-worker/src/scim-review.test.ts`
unless it says otherwise. What the providers send was read in Microsoft's and
Okta's current documentation; no real provider was used.

The first: 1 high, 4 medium, 5 low.

| Finding | What was done |
|---|---|
| High: a deactivation was refused when the same request changed `userName`, or took an `externalId` in use | They are turned off first; what cannot be done of the rest is left as it was |
| Medium: a removal that failed half way was called done by the retry, with the roles still there | Member, roles, groups and entries are one batch; what an older removal left is cleared, also when they come back |
| Medium: somebody added turned off could join by their domain | They get a removed row, which only an invitation or the directory undoes |
| Medium: off and on again lost a person their groups | They keep their place in the provider's groups |
| Medium: two owners removed at once could leave none | Asked inside the write |
| Low: a sign-out could be skipped for somebody let back in from Keeper | What was done is noted against the removal it was for |
| Low: a workspace that no longer had the domain could read a person's new name | Not shown |
| Low: the audit log said that the provider took over somebody it had added, and nothing of ended sessions | Its own entries for both |
| Low: open pages were not asked to check again when the person had no group or teamspace | pages-worker is told who left (`tests/pages-worker/src/teamspaces.test.ts`) |
| Low: the token dialog did not say why a sixth token failed; a comment in the SDK was on the wrong client | It does; moved. Seen in a browser, no test |
| Found while fixing: an invitation from before a deactivation let the person back in | Revoked with it |
| Found while fixing: a person added turned off was recorded before they were signed out | The other way round |
| Found while fixing: a group's name could be 80 characters, a directory's 256 | 256 for the provider's groups |

The second: none high, 3 medium, 8 low.

| Finding | What was done |
|---|---|
| Medium: `GET /Groups` read every group's people by the whole workspace's index, 11.5 s for 500 groups of 1,000 | One query a page, by the group; the filter is in the SQL |
| Medium: a token outlives its maker, who can use it to come back | Kept, and shown: see the departures (`tests/web-console-next/src/members.test.ts`) |
| Medium: so does an API key, and an admin's can send its maker an invitation. Older than KT-7 | Keys have `createdBy` (`tests/identity-worker/src/api-key-admin.test.ts`), and since the change after this one end when their maker leaves (`keys-on-leaving.test.ts`) |
| Low: somebody who joined while they were being turned off stayed in | Taken out again |
| Low: a group whose people could not be written was left behind, empty, and the retry refused | One batch |
| Low: without the domain, each sync revoked an admin's new invitation | Once a removal |
| Low: a sign-out was skipped for somebody who came back and was removed in Keeper in between | As the first review's |
| Low: "off" was not read in a list, as a number, under the schema's name, or beside an operation that is none | It is; nothing else of such a request is done |
| Low: the documentation said that a member the provider never added is left out of its groups | Corrected: they are not |
| Low: a service principal who was removed was named to pages-worker, which refused it | Only people are (`tests/membership-worker/src/project-members.test.ts`) |
| Low: a test did not know of the change to the recheck | Corrected |

The third: 3 low.

| Finding | What was done |
|---|---|
| Low: an older invitation stayed when an admin removed the person at the same moment | Done over when somebody else changed the membership meanwhile |
| Low: after a sign-out that failed, the next try revoked an invitation sent in between | The removal is noted before the sign-out |
| Low: a request that could not be read whole still changed `externalId` as it turned somebody off | It only turns them off |

Not KT-7's, and listed as a follow-up: a page shared with an email address stays
open to that address (KS).

### API keys that end with their maker

After KT-7, with migration `770_identity_key_makers` (an index). An independent
review found 1 medium and 5 low; tests are in
`tests/identity-worker/src/keys-on-leaving.test.ts`.

| Finding | What was done |
|---|---|
| Medium: a role changed while its member was being removed was given to them all the same, and with it they could make a key. Older than KT-7 | A role changes in one batch, and only a member's; a key needs a member too. The last two owners changed at once now leave one |
| Low: a provider that turns somebody off again ends the keys of a person who left earlier | Kept, and said above |
| Low: finding the keys took the square of their number, so with very many a removal could fail | By an index: see the numbers in the pull request |
| Low: a refused key could leave a role that nothing cleared | Cleared when they leave |
| Low: comments and docs said that keys go on working | Corrected |
| Low: an entry that could not be written after the batch was lost in silence | Logged with the keys' ids |
