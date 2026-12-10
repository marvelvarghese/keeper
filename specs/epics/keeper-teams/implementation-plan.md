# keeper-teams — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KT-n-<slug>` branch with the `Orun-Task: KT-n` trailer, created in
Orunbase with its contract first (`docs/keeper/STATE.md` §5). Every task in
this epic changes who can see or do what, so every one gets an independent
review before merge (STATE §5 step 5), recorded in its PR. A milestone is ✅
when its "done when" list is true on stage, recorded in
`IMPLEMENTATION-STATUS.md`.

## KT1 — teamspaces

Backend first: membership routes for project-scoped roles and the policy
actions (with the free plan's project limit raised), then pages-worker's
teamspace table, column, index swap and the change to KS's access function,
then the sidebar and dialogs. Shared packages change (`policy-engine`,
`contracts`, `db`), so the redeploy markers of every Worker that bundles them
are bumped (STATE §7).

**Done when**
- membership-worker answers the project member routes through the edge, and the last teamspace owner cannot be removed
- an org on the free plan can create a fourth teamspace on stage (the materialized limit was raised)
- a closed teamspace's pages are absent for a non-member from the tree, search, backlinks and MCP list_pages, by test and on stage
- an open teamspace's pages are readable by every member; joining puts it in their sidebar at the default role
- a page grant inside a teamspace still adds a guest, and restricting a page inside it still cuts off its members
- moving a top-level page into a teamspace moves its subtree's teamspace in one batch

**Tasks**
- KT-1: teamspace membership routes, policy actions, the project limit
- KT-2: teamspaces in pages-worker and their composition with keeper-sharing's access
- KT-3: the app: sidebar sections, directory, teamspace settings, Move to

## KT2 — groups, audit log and admin settings

**Done when**
- an admin makes a group of three; sharing a page with it lets each read it, and removing one ends their access on the next request
- a group added to a teamspace gives its members the teamspace
- Settings → Audit log lists entries with names, filters by person and type, and exports a CSV of the filtered entries
- with publishing off, the Publish control is disabled and the route refuses; with guests off, a guest grant is refused

**Tasks**
- KT-4: groups (tables, routes, authorization context, grant principal, teamspace member) and Settings → Groups
- KT-5: Settings → Audit log, Settings → Security and `kp_workspace_settings`

## KT3 — single sign-on and provisioning

KT-6 begins with the SAML spike; OIDC lands in the same task regardless.
Both tasks need prod sign-in to work (keeper-release's first task) before
their parity row can be verified on prod.

**Done when**
- an owner verifies a domain by TXT record on stage; a second workspace cannot verify the same domain
- a test IdP (Okta developer or a local mock) signs a person in over OIDC, and over SAML if the spike passed
- with Require SSO on, the email code is refused for that domain and the IdP is the only way in
- a new person at an auto-join domain lands in the workspace instead of a personal one
- an IdP's SCIM client creates, deactivates and groups users; deactivation removes membership and ends sessions
- a SCIM token is refused by every non-SCIM route, by test; parity row 42 is verified on prod and ticked

**Tasks**
- KT-6: verified domains, auto-join, OIDC and SAML sign-in, Require SSO
- KT-7: SCIM 2.0 Users and Groups with SCIM tokens

## Sequencing note

KT needs keeper-sharing (KS) landed: teamspaces change the base of KS's
access function, and groups are KS grant principals. KT3 needs
keeper-release's prod sign-in (an email sender or OAuth on prod) to be
verified on prod, and an IdP account to test with (an Okta developer org is
free). Inside the epic: KT-1 → KT-2 → KT-3; KT-4 needs KT-1 (group teamspace
roles); KT-5 is independent of KT-4; KT-7 needs KT-4 (SCIM groups) and KT-6
(the default role from the connection). keeper-automation (KU) and
keeper-offline (KN) do not depend on KT.
