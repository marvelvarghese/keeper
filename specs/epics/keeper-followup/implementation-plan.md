# keeper-followup — implementation plan

Milestones land in order unless the sequencing note says otherwise. Each task
is one pull request, as `docs/keeper/STATE.md` §5 describes, with its contract
in `tasks/`. A milestone is done when its list is true on stage and its parity
rows are verified on prod, recorded in `IMPLEMENTATION-STATUS.md` and the
parity ledger.

## KX1 — the follow-up

KX-2 is useful with no provider at all, so it does not wait for Google.

**Done when**
- a webhook receives `meeting.notes_ready` within a minute of the notes
- a draft is edited, copied, or opened in the member's mail app; with Google
  connected it is sent and shows in Gmail's Sent
- an attendee opens the shared page as a guest and sees neither the transcript
  nor anything else

**Tasks**
- KX-1: Meetings emit events that webhooks and automations can use.
- KX-2: A member gets a follow-up draft from any page.
- KX-3: A member sends the draft from their own Gmail or Outlook.
- KX-4: A member shares notes with the people who were there.

## KX2 — it files and posts itself

Both are automations over KX-1's event.

**Done when**
- the third instance of a weekly meeting is filed under the same page as the
  first two
- a Slack channel gets a summary with a link when a teamspace's notes are ready

**Tasks**
- KX-5: Recurring meetings are filed where the last one was.
- KX-6: Notes that are ready are posted to a Slack channel.

## KX3 — other tools

Taken only when someone asks for the tool (KX-C). Each needs an owner's
account.

**Done when**
- a Zap runs when notes are ready in a chosen teamspace
- notes appear on the right HubSpot contact and company

**Tasks**
- KX-7: A Zapier app triggers on Keeper's events and creates pages and rows.
- KX-8: Meeting notes go to HubSpot contacts and companies.

## Sequencing note

KX-1 first; KX-2 needs none of it and can run beside it. KX-3 waits for the
owner's OAuth verification to be checked with real accounts. KX-6 needs KU-6.
KX3 waits for someone to ask. KX-4 opens a transcript to guests, so it gets an
independent review.
