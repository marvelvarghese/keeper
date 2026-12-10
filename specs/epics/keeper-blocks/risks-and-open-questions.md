# keeper-blocks — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KB-A — `xl-multi-column` is GPL-3.0 or paid (SETTLED, tied to KP-E)

BlockNote's `xl-` packages are licensed `GPL-3.0 OR PROPRIETARY` (npm, 0.57.1).
GPL-3.0 code can be combined with Keeper's planned AGPL-3.0 code. If the owner
changes KP-E to MIT or another permissive licence, the choice becomes: buy
BlockNote's commercial licence, or replace columns with a block of Keeper's
own (a `columnList` with the same node names, so stored documents keep
working). Revisit whenever KP-E is revisited; keeper-release's licence task
records the decision in `LICENSE` and `NOTICE`.

## KB-B — the server editor with custom specs in a Worker (RISK)

KP-A proved the default schema converts in workerd. Custom specs built with
`createBlockSpec` and `withMultiColumn` have not been tried there; one of them
might touch `document` at schema-build time, and every added block grows a
bundle already near 1.7 MB gzipped. Mitigation: KB-1 starts with the spike and
records the bundle size; if `xl-multi-column` needs a DOM on the server, the
server registers plain node specs with the same names and attributes instead
(the conversions need only the ProseMirror schema).

## KB-C — an old tab deletes a new block (RISK, mitigated)

y-prosemirror deletes nodes the browser's schema does not know, and the
deletion syncs. The schema version in the document and the `schema_too_new`
refusal (design §1) stop an older app from saving. Residual: an old tab that
has not saved since the bump still shows the page without the block until it
tries to save. Acceptable; nothing is lost.

## KB-D — synced content crossing a permission boundary (RISK, mitigated)

A synced block placed on a page shared with a guest shows the guest content
whose origin they cannot open. That is Notion's behaviour and the point of the
feature, but it must not be a way to read anything else: the rule (design
§2.4) lets a reader see the synced document only through a live referencing
page they can read, and a reference made by someone who could not read the
synced block is dropped at merge. KB-4 gets an independent review with tests
for: a guest, a restricted origin, a forged `syncedId` from an agent.

## KB-E — embed frames (RISK, mitigated)

A frame can phish, track or autoplay. The allow-list is fixed in code, URLs
are rebuilt from it at render time, frames are sandboxed, YouTube goes through
`youtube-nocookie.com`, and the CSP's `frame-src` matches the list. Adding a
provider is a code change with review, not a setting.

## KB-F — CSP breaks something (RISK)

An enforced CSP can break the editor, OAuth redirects or the R2 image URLs.
It ships report-only for one deploy and is checked on stage before it is
enforced; `'unsafe-inline'` for scripts stays until a nonce is threaded
through the App Router (later hardening, noted in `docs/keeper/STATE.md`).

## KB-G — reminders through a Durable Object alarm (RESOLVED)

One `WorkspaceScheduler` per workspace with an alarm at the next due time.
Rejected: a cron (near the account's limit; minute granularity), Queues (no
resource or token scope), `setTimeout` in a request (dies with the isolate).
The object keeps no state of its own, so a lost alarm is repaired by the next
merge that touches reminders, and by a check on every page open that re-arms
the alarm if a due reminder is older than five minutes.

## KB-H — buttons run as the clicker (RESOLVED)

A button's `add_row` and `set_values` call KD's routes with the clicker's
session, so a button can never do what its clicker could not. Rejected: running
as the button's author (a privilege escalation through a page anyone can
click).

## KB-I — KaTeX and a hostile formula (RISK, mitigated)

KaTeX with `trust: false` cannot emit links or HTML attributes; `maxExpand`
and `maxSize` bound macro loops and huge glyphs. A render error shows the
source in faint red, never an exception.
