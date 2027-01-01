# keeper-desktop — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **OPEN** (the owner's call).

## KL-A — the second card reads Next's own contexts (RISK, mitigated)

The second card gives its page a router, a path and a query of its own, through
the contexts `next/navigation` reads (`next/dist/shared/lib/…shared-runtime`).
No screen then has to know which card it is on, but the files are not a public
API. They are imported in one place, `components/app/beside-page.tsx`, and
`browser-tests/phone/src/beside.desktop.spec.ts` fails if an upgrade moves them.

## KL-B — the same page in both cards (RESOLVED)

Two editors on one document would fight over its local copy. A page is never
open twice: opening the main page beside itself does nothing, and when the main
card goes to the page beside it, the second card closes.

## KL-C — a recording in the second card (RESOLVED)

Leaving a meeting's page finishes its recording in the background. In the
second card that could happen by a stray Escape or another page, so while it
records only its Close button ends it, and anything else says why not.

## KL-D — Cmd click no longer opens a browser tab (ACCEPTED)

On a link to a page of the workspace it opens beside. Cmd Shift click and the
middle button still open a tab.

## KL-E — the name (OPEN, the owner)

As keeper-phones KZ-F: the app says Memorize, the owner says Keeper. Nothing is
renamed here.
