# keeper-consent — implementation plan

Milestones land in order unless the sequencing note says otherwise. Each task
is one pull request, as `docs/keeper/STATE.md` §5 describes, with its contract
in `tasks/`. A milestone is done when its list is true on stage and its parity
rows are verified on prod, recorded in `IMPLEMENTATION-STATUS.md` and the
parity ledger.

## KW1 — everyone knows

Can run at any time; nothing here waits for another epic.

**Done when**
- the notice is copied in one click when a recording starts
- from the link, signed out, a participant stops the recording and later audio
  is refused

**Tasks**
- KW-1: A member has a notice ready to paste when they record.
- KW-2: Participants see that a meeting is recorded, and can stop it.

## KW2 — a workspace's rules

On KT-5's settings table and audit log.

**Done when**
- with a rule "block: acme.com", a meeting with someone at acme.com cannot be
  recorded from web, desktop or phone
- an admin sets 30 days for transcripts and older ones are gone the next day

**Tasks**
- KW-3: Admins say which meetings may be recorded.
- KW-4: Admins set what is kept, and what AI may do.

## KW3 — less to leak

Independent tasks.

**Done when**
- a scripted reading of a card, an IBAN and a phone number stores none of them

**Tasks**
- KW-5: Card, bank and ID numbers are removed from transcripts before they are
  stored.
- KW-6: The extension posts the notice in a Google Meet chat.

## Sequencing note

KW1 can run at any time, and should be live before keeper-capture reaches
everyone. KW2 needs KT-5. KW-5 stands alone; KW-6 needs KU-8's extension. KW-2
and KW-3 get an independent review.
