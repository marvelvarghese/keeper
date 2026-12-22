# KT-7 (SCIM) — hand-over

**Delete `wip/` before the pull request.** Written 2026-12-23. Branch
`orun/KT-7-scim`, from `origin/main` at `00db5fcd` (KT-6). `main` has since had
#187 (meetings-worker only; no conflict expected). Merge `origin/main` in; never
force-push.

KT-1 to KT-6 are merged: #170, #174, #177, #179, #183, #186. Their branches
are finished with. Nothing of KT-5 or KT-6 is left to renumber: KT-5 landed as
`550_pages_workspace_settings` and KT-6 as `560_identity_sso`.

## Done

- The code: edge facade, tokens, Users, Groups, SDK, Settings → Security →
  SCIM provisioning, migration `570_identity_scim`.
- Tests, docs, `docs/keeper/STATE.md`, and the KT-7 parts of
  `specs/epics/keeper-teams/IMPLEMENTATION-STATUS.md` (departures, as built,
  what is not checked).
- The screen, in a browser against a local fake of the API: empty, error, token
  shown once (Escape keeps it), list, revoke, at 1211px and 375px.

## Test state

At commit `535c95a1` all pass: identity-worker 327, membership-worker 439,
db 719, api-edge 824, web-console-next 1042, SDK 273; typecheck and lint of
those packages and their test packages. Added after it and passing on their
own: `packages/sdk/src/__tests__/scim.test.ts` (SDK now 274) and
`tests/identity-worker/src/scim-protocol.test.ts` (7). The whole
identity-worker suite was not run again with that file in it.
`orun validate` passes and the prod plan builds.

## Left

1. The independent review's findings, under "Review" below. Fix what is right, each with a test that failed before, and
   add an "Independent review of KT-7" table to the status file, as KT-6 has.
2. Migration number: `570` is free on `main`, but #188 (KH-1) has
   `570_meetings_chat` and #189 (KE-1) has `560_pages_knowledge`. Look again
   just before opening the pull request and before merging.
   `helpers/bump.py` renumbers; `helpers/addmig.py` refreshes the checksum.
3. Merge `origin/main`, run the suites again, delete `wip/`.
4. Pull request, all checks green, squash merge, then look at the deploy run.
   KT-6's deploy run on `main` succeeded.
5. Status file: put the pull request's link in the milestone table (KT3 row).
   The epic stays `backlog`, as every other epic does, and parity row 42 stays
   unticked: stage and prod checks wait for prod sign-in (KR-1).

## Review

Stopped early because of the move. **None of these is fixed.** "Ran" was
reproduced by the reviewer through the real edge, identity-worker and
membership-worker (`review-probes.test.ts`, which prints and does not assert);
"read" was traced in the code only. What is said of Okta and Entra ID is from
memory, not looked up. Paths: `users.ts` is
`apps/identity-worker/src/scim/users.ts`; `remove-member.ts` and
`internal-members.ts` are in `apps/membership-worker/src/handlers/`.

1. **High, ran.** A deactivation is refused when the same request also changes
   `userName` (400) or takes an `externalId` in use (409): PUT with a new
   `userName` and `active: false`, or a PATCH with both. The person stays a
   member and signed in, and each retry fails the same way. `users.ts`
   `replace`, `patch`, `apply`. Fix: deactivate first, then refuse the rest or
   answer success. Test all three shapes. An email changed at the provider also
   fails on every later sync: support it, or say so.
2. **Medium, ran.** A removal that fails between the member row and the role
   rows: the retry says `not_a_member` and answers 200, with the roles
   unrevoked, no `membership.removed` entry and no recheck. `active: true` then
   brings the old roles back, an owner's too. `remove-member.ts`,
   `internal-members.ts` `handleInternalRemove`, `packages/db/src/membership/join.ts`
   (`restore`). Fix: member, roles and audit entry in one batch; revoke
   leftover roles when restoring, and on `not_a_member`.
3. **Medium, ran.** Someone added with `active: false` has no membership row, so
   where the domain lets its people join they can join by themselves. Reads the
   same for joining through the provider. `users.ts` `create`,
   `internal-members.ts` `handleInternalJoin`. Fix: refuse `domain` and `sso`
   joins for someone the directory has off, or write a removed row.
4. **Medium, Keeper's side ran.** Off and on again leaves a person out of their
   SCIM groups, and the provider may have nothing to send. `remove-member.ts`
   (`leaveAll`), `scim-groups.ts` `changePeople`. The status file has this as a
   departure. Fix: keep their SCIM groups and restore them, or tell admins.
5. **Medium to low, read.** Two owners removed at once can leave none: the count
   comes before the write. One concurrent run did not show it. Older than this
   branch. Fix: the condition in the UPDATE's `WHERE`
   (`packages/db/src/membership/repository.ts` `removeMember`).
6. **Low, read.** A stale `signed_out_at` can skip a sign-out: SCIM off, let
   back in from Keeper, SCIM off again with the sign-out failing; the retry
   answers 200. Fix: clear it when the outcome is `removed`, before signing out,
   and when `active: true` is applied to a member.
7. **Low, ran.** A workspace that no longer has the domain still reads the
   person's current name. Fix: leave the name out for someone who is not a
   member and not at its domains.
8. **Low, first three ran.** Audit: adding someone inactive writes nothing; a
   retry after a failed `addUser` says "Took over a member"; POST with
   `active: false` for the only owner answers 409 and keeps the SCIM row;
   ending sessions is not recorded.
9. **Low, read, older than this branch.** Someone with no groups or teamspaces
   is removed with a page of the workspace section open: no recheck is sent
   (`apps/membership-worker/src/teamspace-recheck.ts`).
10. **Low, read.** The sixth token shows only "Couldn't create the token"; the
    dialog's error is not tied to its field; in `packages/sdk/src/index.ts` the
    KT-6 comment now sits above `scim` instead of `sso`.

Found sound: what a token reaches, forged headers, tenant isolation, the domain
checks, groups made in Keeper, bind limits, the token's secret.

Not reached: whether a pending invitation lets a deactivated person back in;
agent (`kpa_`) tokens after a deactivation; the rooms' own recheck timer; Okta's
and Entra ID's current documentation; group name lengths; the cost of `GET
/Groups` for a large directory; tokens when a workspace is deleted or their
maker leaves.

## Not in the status file yet

- `byScimId` in `packages/db/src/membership/groups.ts` has no caller: use it or
  drop it.
- `tests/contracts` has two failures from before this task (`pages constants`).
  The protocol tests are in `tests/identity-worker` so that CI does not plan
  that package.

## Drafts here

- `preview-proxy.mjs <path to apps/web-console-next>`: `next dev` behind a fake
  API on port 4107 (app on 3107); open `/w/local/home?settings=security`.
- `helpers/`: `t.sh` (suites), `j.sh` (one file), `tc.sh` (typecheck, lint),
  `addmig.py`, `bump.py`, `ci.sh` (commit with trailers), `pr.sh`, `waitci.sh`.

## Follow-ups, not this task's to fix

- webhooks-worker `delivery.ts`: `PAGE_ID_RE` looks for `page_`, ids are `pg_`.
- integrations-worker `inbound-pipeline`: 5 failures when last run; look again.
- Duplicate `reminders` line in the pages-worker router; duplicated enhance
  rows in the meetings-worker overview; `synced.ts:91` lint; unused `join`
  import in pages-worker `access.test.ts`.
- The edge's idempotency key has no actor and replays before authentication.
- The inbox's `unreadCount` counts pages the reader cannot open.
- A policy-worker outage reads as 404.
- `DELETE /projects/{prj}` does not reach `kp_teamspaces`; private teamspaces
  can be counted through the projects list.
- An admin can add themselves to a group to reach what it was given.
- The audit log's person and kind filters have no index of their own.
- The `auth` rate family can be avoided by changing the bearer token.
- Groups made over SCIM stay read-only after a workspace stops using SCIM.
- events-worker's actor types lack `agent` and `scim`.
