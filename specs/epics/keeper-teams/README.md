# Epic: keeper-teams (KT)

**A Keeper workspace is flat: every member sees one tree, permissions are
per page (keeper-sharing), people are added one email at a time, and nobody
can see who did what. That is fine for ten people and wrong for a hundred.
This epic adds teamspaces, groups, an audit log screen, workspace security
settings, single sign-on and SCIM. The idea that keeps it small is that the
baseline already has most of the machinery with no screen on it: a teamspace
is a baseline project, teamspace membership is a project-scoped role
assignment that membership-worker and the policy engine already understand,
and the audit log is the events worker's existing route.**

This is for the workspace owner of a company or a club with several teams.
When it ships they can give each team its own section of the sidebar with its
own members, share with a group instead of twelve emails, see and export
every audited action, turn off public pages and guest invites, make everyone
at their domain sign in through Okta, Entra or Google Workspace, and have
joiners and leavers handled by their identity provider.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KT** (KT1–KT3) |
| Owner(s) | `apps/membership-worker` (teamspace membership, groups) · `apps/projects-worker` (the teamspace's project row) · `apps/pages-worker` (teamspace pages, access composition, workspace settings) · `apps/identity-worker` (domains, SSO, SCIM users) · `apps/api-edge` (routes, the SCIM door) · `packages/policy-engine` · `packages/contracts` + `packages/sdk` · `apps/web-console-next` |
| Builds on | keeper-core KP1 as built · keeper-sharing (KS): `kp_page_grants` and the one effective-access function · keeper-release (KR): working sign-in on prod · the baseline's projects, project-scoped roles, events worker and billing worker |
| Changes | Adds tables to the membership, identity and pages contexts, one edge facade (SCIM), and screens for teamspaces, groups, audit log, security and SSO. The baseline's project routes are reused, not changed. |
| Decisions locked | (1) A teamspace is a `projects_projects` row; its members are project-scoped role assignments; Keeper's own settings for it are `kp_teamspaces`. (2) Every page records its teamspace; at a teamspace's root the base access is teamspace membership, not the whole workspace; keeper-sharing's grants and restrictions apply on top unchanged. (3) Groups live in membership-worker and are expanded in the authorization context; a group is a grant principal and can be a teamspace member. (4) Domain verification is one identity table used by SSO enforcement and auto-join. (5) SAML is built in identity-worker on a maintained library after a spike, with OIDC as the fallback and the first protocol shipped; no third-party broker. (6) SCIM has its own token type, never an API key. |
| Gate | KT-1 is invisible (routes); KT-3 is the first visible change. |
| Shipped as | |

## Read order

1. `design.md` — teamspaces and access, groups, the audit screen, settings, SSO, SCIM, plans
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KT1 — teamspaces | teamspace membership routes, `kp_teamspaces`, `kp_pages.teamspace_id`, access composition, sidebar sections and directory | a closed teamspace is invisible to non-members everywhere; an open one is joinable |
| KT2 — groups, audit log and admin settings | groups as principals, Settings → Audit log, Settings → Security | a group grant follows group membership; the audit log filters and exports |
| KT3 — single sign-on and provisioning | verified domains, OIDC and SAML sign-in, SSO enforcement, auto-join, SCIM 2.0 | an IdP signs people in and removes them |
