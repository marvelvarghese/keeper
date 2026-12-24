# keeper-knowledge — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KE-A — a database of people built by watching a calendar (RISK, mitigated)

These are other people's names and addresses. Private by default, only from the
member's own meetings, no lookups, deletable and exportable like any row, and
offered before past meetings are used. The privacy page must say it before KE-2
is on in prod.

## KE-B — private rows, or one shared set from the start (RESOLVED)

Shared would be tidier and would publish attendee lists that only the creator
can see today. Private first, sharing by choice (KE-7).

## KE-C — two rows for one person (RISK)

Someone with two addresses becomes two people. The member can merge two rows of
their own with KE-7's screen; name-only matching is refused because two people
can share a name.

## KE-D — moving to-dos (RISK)

Copy, count, then switch, per member; the old table stays a release. A failed
count leaves the member on the old list and is logged.

Open: a member who never makes a Tasks database keeps their to-dos in
`kg_todos`. What becomes of those lists is to be decided before it is dropped.

## KE-E — databases the member did not ask for (RISK)

They are made on first use, from an offer, not at sign-up. Deleting one turns
it off for good.

## KE-F — Keeper's writes fighting the member's (RESOLVED)

The fill table decides: never over a typed value, never over a cleared one.

## KE-G — a workspace of heavy meeting users fills D1 (ACCEPTED)

A few rows a meeting. The 25-attendee rule bounds the worst case.
