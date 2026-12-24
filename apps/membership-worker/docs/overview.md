# membership-worker

Cloudflare Worker for the Membership org runtime

Part of the keeper runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable — reached only through `api-edge` service bindings.

## Depends on

- **policy-worker** — Cloudflare Worker for policy authorization decisions
- **billing-worker** — Cloudflare Worker for the Billing API surface (private, service-binding only)
- **cloudflare-d1** — Provisions the Cloudflare D1 platform database for stage and prod

## Depended on by

- **api-edge** — Cloudflare Worker for the API edge Runtime
- **config-worker** — Cloudflare Worker for the Config read-only API surface
- **events-worker** — Cloudflare Worker for the Events and Audit runtime
- **identity-worker** — Cloudflare Worker for the Identity auth runtime
- **integrations-worker** — Cloudflare Worker for the integrations bounded context — provider connections (GitHub App first), inbound delivery inbox, repo links, and the installation-token broker
- **metering-worker** — Cloudflare Worker for the Metering API surface (usage recording, quota checks)
- **projects-worker** — Cloudflare Worker for the Projects runtime
- **webhooks-worker** — Cloudflare Worker for webhook endpoint, subscription, and delivery-attempt management

## Who creates a workspace

A signed-in person (`POST /v1/organizations`), who becomes its owner. Any
other caller, an API key included, gets 403 `forbidden`.

## Who may make or remove an owner

Owners and admins change roles, invite and remove (policy:
`organization.member.update_role`, `organization.invitation.create`,
`organization.member.remove`). Only an owner may give the owner role, by role
change or invitation, or change the role of someone who holds it or remove
them; an admin gets 403 `forbidden`. The policy decides on the action
alone, so the handlers check the role (`isOrganizationOwner`). An API key for
an owner is held to the same in identity-worker, SCIM removes no owner, and a person let in by domain,
single sign-on or SCIM gets `viewer` or `builder`, or what they were invited as.

## An API key never holds more than its maker

A key's role is written when it is made, and compared with its maker's each
time it is read (`packages/db/src/membership/key-roles.ts`, behind
`listRoleAssignments`, so for every Worker that asks here). When the maker's
role goes down, in whatever way, the key goes down with it: an owner's key
works as an admin's once they are an admin. A key at or below the maker's role
is not touched, and a key gets its role back with its maker. For a key made
with a key, the person who made the first one counts.

- **Nothing left**: the maker is out of the workspace, or their role has
  nothing in common with the key's (a `billing_admin`'s viewer key). The key
  still signs in, and opens nothing.
- **Billing**: an admin may make a `billing_admin` key, so it goes on while its
  maker is an admin.
- **An automation** made with a key is turned off when it runs while the key
  may not edit, and stays off when the key gets its role back.
- **A project's key** follows the higher of the maker's role in the workspace
  and in that project, groups included.

## Teamspaces (keeper-teams)

A teamspace is a project, and its people are project-scoped rows of
`membership_role_assignments`: `project_admin` owns it, `project_builder`
edits in it, `project_viewer` reads it.

| Route | What it does | Who |
|---|---|---|
| `GET /v1/organizations/{org}/projects/{prj}/members` | the teamspace's people, one role each (the edge adds names) | its members; `teamspace.manage` |
| `PUT …/projects/{prj}/members/{usr}` | `{ role }`: add a workspace member or change their role | `teamspace.manage` (owners, admins, the teamspace's owners) |
| `DELETE …/projects/{prj}/members/{usr}` | remove someone, or leave | `teamspace.manage`, or oneself |
| `PUT /v1/internal/membership/project-members` | pages-worker only. `mode: "create"`: the owner of a project nobody has ever held (409 otherwise); `mode: "join"`: a role below owner for someone who has none, and no change to anyone who has one | internal |

A teamspace keeps an owner: a change that would leave none answers 409
(`details.reason = "last_owner"`), decided inside the SQL. The one exception is
removing its only owner from the workspace, which nothing holds up: the
answer's `teamspacesWithoutOwner` and the audit entry (`ownerless: true`) name
the teamspace, and a workspace owner or admin gives it a new one with the
`PUT`. A person's teamspace role does not follow their workspace role: someone
made a workspace viewer keeps the teamspaces they own or edit.

API keys never change people and never read them through a role in the
teamspace. Changes are audited as `teamspace.member.added` and
`teamspace.member.removed`, in the same batch as the change: without its entry
a change does not happen.

After a change to a teamspace's people, or when someone leaves the workspace,
it tells pages-worker (`PAGES_WORKER`), which has the live rooms of the
teamspace's pages check access again. Best effort: every request checks access
anyway, and a room checks by itself every five minutes.

## Groups (keeper-teams KT-4)

A group is a named set of the workspace's members. A page can be shared with
one (pages-worker) and one can have a role in a teamspace. What it gives is
read with who is in it at each request, never copied to its people.

| Route | What | Who |
|---|---|---|
| `GET /v1/organizations/{org}/groups`, `GET …/groups/{grp}` | the groups; one with its people | members |
| `POST …/groups`, `PATCH`/`DELETE …/groups/{grp}` | `{ name, description? }`; 409 `name_taken`, `limit` | owners and admins |
| `PUT`/`DELETE …/groups/{grp}/members/{usr}` | add a workspace member, or remove them | owners and admins |
| `PUT`/`DELETE …/projects/{prj}/groups/{grp}` | `{ role }`: the group's role in a teamspace | `teamspace.manage` |
| `POST /v1/internal/membership/groups/lookup` | pages-worker only: which of these groups exist, and how many people each has | internal |

A group SCIM manages (`managedBy: "scim"`) keeps its name and people from the
identity provider (409 `managed_by_scim`); what it is given is still set here.
A group is never a teamspace's last owner. The Worker deploys after
`db-migrate`: the authorization context reads these tables on every request.

## SCIM (keeper-teams KT-7)

`src/handlers/scim-groups.ts` is `/scim/v2/{org}/Groups`, from api-edge only
and with a SCIM token as the actor. It sees and changes groups made over SCIM;
one made in Keeper is 404 there. People who have never been in the workspace are
left out of a group rather than refused. Somebody it has turned off keeps their place in
its groups, which gives them nothing until they are back; deleting them, or an
admin removing them, takes them out. identity-worker, which answers `Users`, asks this
Worker for who is a member (`POST /v1/internal/membership/members/standing`),
to add someone (`…/members`, `via: "scim"`, which also brings back a removed
person, at the role given) and to remove them (`…/members/remove`, the same
code as removing a member in the app, except that no owner goes).

## Leaving the workspace

`leaveOrganization` (`packages/db/src/membership/leave.ts`) writes a removal in
one D1 batch: the member's row, their roles, their groups, the API keys they
made (identity's tables, in the same database), the shares of the workspace's
pages with their account's email address (pages' table, KR-25), the invitations
waiting for that address (KR-27) and the audit entries, all or none. Pages shared with them as a member open again if they come
back; those shared with their email are shared anew. A share or an invitation made to
the address after the removal works, and a removal said twice leaves it. Only
the directory's own first word on somebody ends an invitation that waits for
them, whoever took them out before. Whether they are the only owner is asked inside it, so of
two owners removed at once one stays. When an admin removes somebody, whether
that person is an owner is asked there too. pages-worker is then told who left, and
the live rooms check again.
