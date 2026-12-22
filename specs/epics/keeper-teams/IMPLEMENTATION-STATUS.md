# keeper-teams (KT) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KT1 — teamspaces | KT-1 and KT-2 merged; KT-3 in review | [#170](https://github.com/marvelvarghese/keeper/pull/170), [#174](https://github.com/marvelvarghese/keeper/pull/174) |
| KT2 — groups, audit log and admin settings | | |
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
  It was so before KT-2.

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
