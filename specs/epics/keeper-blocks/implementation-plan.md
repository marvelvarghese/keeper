# keeper-blocks — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KB-n-<slug>` branch with the `Orun-Task: KB-n` trailer, created in
Orunbase with its contract first (`docs/keeper/STATE.md` §5). A milestone is ✅
when its "done when" list is true on stage, recorded in
`IMPLEMENTATION-STATUS.md`. Every block task has the same two done-when lines:
the block is registered in `apps/pages-worker/src/doc/editor.ts`'s server
schema through `packages/blocks`, and the schema parity test passes.

## KB1 — one schema, columns and equations

KB-1 is the foundation and the riskiest step: a spike in the Workers runtime
(as KP-A was) that `ServerBlockNoteEditor.create({ schema })` with custom block
specs and `withMultiColumn` converts both ways with no DOM, then the package,
the extraction of the app's schema into a DOM-free module, the parity test,
and the version guard. Then columns and the table of contents, then equations.
Shared packages change here, so each task bumps the `# orun: redeploy` line in
`apps/pages-worker/component.yaml` (STATE §7).

**Done when**
- `packages/blocks` exists; pages-worker and the app build their editors from it; the parity test runs in the pages-worker lane
- a spike result (bundle size before and after, a round-trip in workerd) is recorded in the KB-1 PR
- on stage a page with two columns, a table of contents and block and inline equations reloads intact
- search finds an equation by its LaTeX, and MCP `get_page` shows the columns, contents marker and equations
- a tab loaded before a schema bump turns read-only with the reload line instead of saving

**Tasks**
- KB-1: the shared editor schema, the server registration path, the parity test and the version guard
- KB-2: columns (xl-multi-column) and the table of contents
- KB-3: block and inline equations with KaTeX

## KB2 — synced blocks and embeds

Synced blocks need `mergeUpdate` to accept a second kind of document, and
access to compose with keeper-sharing's grants; they get an independent review
because they can move content across a permission boundary. Embeds bring the
app's first Content-Security-Policy.

**Done when**
- a synced block created on one page and pasted into two more shows one edit on all three, live in an open room
- a member who can read only one of those pages can read the synced content there and nothing of the others
- Unsync turns a reference into ordinary blocks; a synced block with no references for 30 days is purged
- YouTube, Vimeo, Loom and Figma links embed in sandboxed frames; a stored embedUrl off the allow-list is not framed
- the app sends an enforced CSP on stage with no violations in the console on the page, home and login screens

**Tasks**
- KB-4: synced blocks (documents, references, access, the nested editor)
- KB-5: embeds (allow-list, resolve route, sandboxed frames) and the app CSP

## KB3 — buttons and reminders

The button gives KU its action vocabulary. Reminders bring the
`WorkspaceScheduler` Durable Object that KU later reuses for automation runs.

**Done when**
- a button with insert_blocks adds a to-do list below itself; one with add_row adds a database row as the clicker
- a viewer clicking an add_row button gets the normal refusal, not a row
- typing @tomorrow makes a date mention; setting a 1-hour reminder fires an inbox entry and an email at that time on stage
- deleting the mention cancels its reminder; the scheduler holds no state outside D1
- parity row 40 is verified on prod and ticked in parity-check.md

**Tasks**
- KB-6: the button block and the shared action union
- KB-7: date mentions, reminders and the workspace scheduler

## Sequencing note

KB needs keeper-core KP1 only for KB1. KB-4 needs keeper-collab (KC) for the
room to serve a synced document live (without KC it saves over HTTP like any
page) and keeper-sharing (KS) for its access rule; KB-5 needs keeper-files
(KF) for the bookmark block it sits beside and the files origin in the CSP;
KB-6's add_row needs keeper-databases (KD); KB-7 needs KC's inbox and the `@`
menu. If KF or KC already added custom blocks or inline types, KB-1 moves
them into `packages/blocks` in the same PR. keeper-offline (KN) depends
on KB-1's version guard. keeper-automation (KU) depends on KB-6's action union
and KB-7's scheduler.
