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

## Teamspaces (keeper-teams)

A teamspace is a project, and its people are project-scoped rows of
`membership_role_assignments`: `project_admin` owns it, `project_builder`
edits in it, `project_viewer` reads it.

| Route | What it does | Who |
|---|---|---|
| `GET /v1/organizations/{org}/projects/{prj}/members` | the teamspace's people, one role each (the edge adds names) | its members; `teamspace.manage` |
| `PUT …/projects/{prj}/members/{usr}` | `{ role }`: add a workspace member or change their role | `teamspace.manage` (owners, admins, the teamspace's owners) |
| `DELETE …/projects/{prj}/members/{usr}` | remove someone, or leave | `teamspace.manage`, or oneself |
| `PUT /v1/internal/membership/project-members` | pages-worker only: a new teamspace's owner, or a person joining an open one | internal |

A teamspace keeps an owner: a change that would leave none answers 409
(`details.reason = "last_owner"`), decided inside the SQL. API keys never
change people. Changes are audited as `teamspace.member.added` and
`teamspace.member.removed`.
