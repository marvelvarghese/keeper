# keeper-teams (KT) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KT1 — teamspaces | KT-1 in review | |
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

## KT-1 — as built

- `packages/db/src/membership/project-members.ts` keeps one role a person and
  one owner a teamspace inside its SQL (one batch), so two changes at once
  cannot both pass. Only `user` rows count: a project-scoped API key is not a
  member and not an owner.
- A project nobody has ever held a role in answers 404: a teamspace always
  gets its owner as it is made.
- Tests: `tests/membership-worker/src/project-members.test.ts` runs the real
  router, SQL and policy engine on SQLite.
