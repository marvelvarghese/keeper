# keeper-capture — implementation plan

Milestones land in order unless the sequencing note says otherwise. Each task
is one pull request, as `docs/keeper/STATE.md` §5 describes, with its contract
in `tasks/`. A milestone is done when its list is true on stage and its parity
rows are verified on prod, recorded in `IMPLEMENTATION-STATUS.md` and the
parity ledger.

## KY1 — what was on screen

The browser first: no native code, and it settles sampling and storage for the
others. KW1 should be live before these reach everyone.

**Done when**
- a 20-slide talk in a shared tab gives 18 to 25 snapshots, each at the right
  moment
- the notes place a slide where it was discussed, and the member can remove it

**Tasks**
- KY-1: The browser keeps the slides shown in a shared tab.
- KY-2: Snapshots appear in the notes where they were discussed.
- KY-3: The desktop app keeps the slides of a meeting window.

## KY2 — speak instead of type

KY-4 before KY-5; KY-5 last, for its permission.

**Done when**
- holding a key and speaking puts text at the cursor within two seconds of
  release, offline
- the same works in another app, and nothing is typed when the permission is
  missing

**Tasks**
- KY-4: A member dictates into any Keeper page on the desktop.
- KY-5: A member dictates into other apps from the desktop.

## Sequencing note

KY-1, then KY-2. KY-1 needs nothing but keeper-files; KY-2 needs KV-5. KY-3
needs a Mac and a Windows machine to check. KY-4 before KY-5, which waits for
KN-7.
