# Epic: keeper-followup (KX)

**Notes reach the people who need them: a draft you approve, a share with
attendees, and Slack, Zapier or a CRM when notes are ready.**

Notes are worth most in the hour after a meeting, and that is when Keeper goes
quiet: the member copies text into an email, pastes a summary into Slack and
files the page by hand. meetings-worker emits no events, so not even a webhook
can help.

For people whose meetings end with "I'll send that over".

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KX** (KX1–KX3) |
| Builds on | keeper-automation (KU): the event catalogue, webhooks, automations, KU-6 Slack destinations · keeper-sharing (KS): guests · keeper-meetings (KG): calendar OAuth in integrations-worker |
| Changes | meetings-worker emits events; integrations-worker gains a send-only mail scope and a CRM provider; reverses KG §15 "no follow-up email" |
| Decisions locked | (1) Keeper never sends an email the member has not seen and pressed Send on. There is no automatic sending. (2) The mail permission is send-only (`gmail.send`, `Mail.Send`), asked for when first used. Keeper does not read mail. (3) One event, `meeting.notes_ready`, drives everything downstream; no integration has a path of its own. (4) Calendars stay read-only. (5) An integration sends what its author could open, checked when it runs. |
| Gate | Sending needs the owner's OAuth clients verified for the mail scope (KX-A). KX-5 needs KU-6. |
| Shipped as | |

## Rules shared by KV, KH, KE, KX, KW and KY

1. Keeper is for notes and data; it works in full with no recording and no AI.
2. AI never changes a member's own words unless asked, and it can be undone.
3. Nothing a member cannot open is read, shown or sent for them.
4. What Keeper makes from a meeting is an ordinary page, block or row:
   editable, shareable, exportable. Transcripts, drafts and chat history are
   the exceptions, and each spec says why.

## Read order

1. `design.md` — the model, the routes, what is out
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KX1 — the follow-up | Events, the draft, sending it, sharing | the follow-up is sent two clicks after the notes appear |
| KX2 — it files and posts itself | Recurring meetings, Slack | the weekly sync is always in the right place, and the channel knows |
| KX3 — other tools | Zapier, HubSpot | notes reach the tools a team already uses |
