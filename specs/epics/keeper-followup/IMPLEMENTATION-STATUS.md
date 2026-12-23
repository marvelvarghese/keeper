# keeper-followup (KX) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KX1 — the follow-up | KX-1 live; KX-2, KX-4 in review | #237, #243 |
| KX2 — it files and posts itself | | |
| KX3 — other tools | | |

## Checked on a deployed environment

- **KX-1**, stage, 2026-12-23: making a meeting, sending audio and pressing Stop
  twice still work. **Not seen:** any of its events arriving at a webhook. No
  endpoint can be made on stage while `SECRET_ENCRYPTION_KEY` is not set there
  (503), and `meeting.notes_ready` needs `MEETINGS_LLM_API_KEY` as well.

## Departures from the design

- **KX-1: an event also names the meeting** (`meetingId`), and its page's title
  where everyone in the workspace may know it. A page that is restricted, or in
  a teamspace that is not open, gives no title, as KU-3 and KT-2 have it, and
  the name is asked for again when a webhook is sent.
- **KX-1: `meeting.notes_ready` is sent for every run that wrote notes**, so
  enhancing again sends it again, with the new run's id. A run that failed
  sends nothing.
- **KX-1: `meeting.recording_stopped` is sent at Stop**, when no more audio is
  taken; the last of the transcript can come minutes later. It is also sent when
  someone in the meeting stops it (KW-2), naming no one. A meeting stopped
  without having been recorded sends none.
- **KX-1: these events have no audit entry.** The page's own is there already,
  and the audit log is for what shapes the workspace.
- **KX-1: `meeting.shared` is in the catalogue, and nothing sends it before
  KX-4**, which is where notes can first be shared with attendees.
- **KX-1: there is no automation trigger *notes are ready*.** Automations belong to
  a database (KU-4). KX-6 posts the notes without one.
- **KX-2: a draft never waits for a model.** Without one, or with the
  workspace's AI notes off, or when it fails and the member asks for it, the
  draft is put together from the notes' own lines.
- **KX-2: a member has one draft for a page**, kept for 30 days after it was last
  changed. Writing it again replaces it. When the page is closed to them the
  draft can't be read either.
- **KX-2: only the member who made the meeting is offered its guests' addresses**,
  as an invite is theirs. Anyone else who can open the page types them in.
- **KX-2: the draft's row has a `state`** that nothing changes yet: it is there for
  KX-3, which sends it.
- **KX-2 does not read About me** (KE-8): it was turned on for Enhance and the
  chat, it is private, and a follow-up goes to other people.
- **KX-4: closing a transcript comes before sharing, opening it after**, so no
  guest reads it in between.
- **KX-4: guests lose the transcript when the workspace turns guests off, keeps
  transcripts to who recorded, or the page goes to the trash**, whatever was
  ticked.
- **KX-4: sharing with attendees never lowers what someone already has.** An
  attendee who can edit the page keeps that.
- **KX-4: `meeting.shared` can count too few** when two members share the same
  meeting at the same moment. Accepted: the sharing itself is not affected.
- **KX-4: anyone who can share the page sees that guests read its transcript**, and
  can stop it.
- **KX-5: the server moves the page once it is made**, as the member who made the
  meeting, so what they may no longer do is not done.
- **KX-5: the top of a teamspace is a place too**, beside a page.
- **KX-5 also touches integrations-worker, api-edge** and the SDK, which its
  contract does not list: a series is known by Google's `recurringEventId` or
  Microsoft's `seriesMasterId`.
- **KX-5: `kg_series` has no Slack channel.** KX-6 keeps those apart, as a
  teamspace has one too.
- **KX-6: it is not an automation**, so a teamspace or a series has a channel of its own instead (`kx_note_rules`).
  It uses KU-6's
  channels, sender and scheduler. The log is shown where the channel is chosen.
- **KX-6: the points come from the Enhanced notes only**: decisions, then action
  items, then the rest. What the member typed themselves is not posted, nor the
  times in the transcript. Notes written without Enhance are not posted.
- **KX-6: a series is its member's own**, and is posted only when its page is
  where the whole workspace may read it: one filed in a closed or private
  teamspace is skipped. A closed or private teamspace's own managers may choose
  a channel for it.
- **KX-6: a message Slack did not answer for is not sent again**, unlike an
  automation's: it may have arrived, and a meeting is posted once.
- **KX-6: when a teamspace and a series name one channel**, the one post is in
  the teamspace's log.
- **KX-6 also touches api-edge** (the route) and the SDK, which its contract does
  not list.
- **KX-3 is built and off.** No mail client is set up: Google has not verified the
  app for `gmail.send` (KX-A), and the clients are the owner's to make. Nothing
  has been sent through Google or Microsoft; their answers are stand-ins in the
  tests.
- **KX-3: `openid email` is asked for beside the scope to send**, as neither
  `gmail.send` nor `Mail.Send` says whose address it is, and Send has to show it.
- **KX-3: the connection is a table of its own**, not a second consent on the
  calendar's row: other tokens, ended apart. Its client may be the calendar's or
  not; the runbook says what each means for disconnecting.
- **KX-3: a send names the version of the draft** the member had before them, and
  the address. Another version, or another account connected since, sends nothing.
- **KX-3: an `unknown` one is settled by the member**: it was in their Sent, or it
  is a draft again. The design leaves open how it ends.
- **KX-3 also touches db and db-migrate**, which its contract does not list, and
  gives meetings-worker a binding to integrations-worker.
- **KX-3: reviewed independently**; its seven findings are fixed, each with a test
  where one can show it. Left for when a client exists: how Google's revoking and
  Outlook's named sender behave for real (integrations-worker's runbook).
