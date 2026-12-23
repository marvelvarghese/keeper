# keeper-followup — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KX-A — mail scopes need verification (OPEN: the owner)

Google must verify the app for `gmail.send`, as for the calendar scope (KG-G);
do both in one submission. Some Microsoft tenants need an admin's approval.
KX-2 is useful without either.

## KX-B — sending something wrong in the member's name (RISK, mitigated)

No automatic sending, recipients never filled in unseen, the draft written from
notes only, one send per draft.

## KX-C — integrations nobody asked for (SETTLED)

KX-7 and KX-8 start when a member asks for that tool. Salesforce, Attio and
others wait behind the same interface.

## KX-D — sharing notes shares every word with members (RISK)

A guest cannot open a transcript today, and KX-4 opens it only when ticked. A
member given the page can open its transcript, which the sharer may not expect.
KX-4's dialog says so; limiting it for members is KW-4's setting.

## KX-E — a CRM token reaches a lot (RISK, mitigated)

Smallest scopes (contacts, companies, notes), encrypted at rest, held by
integrations-worker only, revoked on disconnect, independent review.
