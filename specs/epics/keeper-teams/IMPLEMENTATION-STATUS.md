# keeper-teams (KT) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KT1 — teamspaces | KT-1, KT-2 and KT-3 merged | [#170](https://github.com/marvelvarghese/keeper/pull/170), [#174](https://github.com/marvelvarghese/keeper/pull/174), [#177](https://github.com/marvelvarghese/keeper/pull/177) |
| KT2 — groups, audit log and admin settings | KT-4 merged, KT-5 in review | [#179](https://github.com/marvelvarghese/keeper/pull/179), [#183](https://github.com/marvelvarghese/keeper/pull/183) |
| KT3 — single sign-on and provisioning | | |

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
