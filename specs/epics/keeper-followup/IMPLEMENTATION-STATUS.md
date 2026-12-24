# keeper-followup (KX) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KX1 — the follow-up | KX-1, KX-2 and KX-4 live; KX-3 live and switched off | #237, #243, #261, #267 |
| KX2 — it files and posts itself | KX-5 and KX-6 live | #263, #266, #268 |
| KX3 — other tools | KX-7: the triggers and actions are built, without the app on Zapier's platform; KX-8 not started | #278 |

Parity row 51 is not ticked: attendees can be shared with, but nothing can be sent
from Keeper until KX-3 is switched on.

## Checked on a deployed environment

- **KX-7**, stage, 2026-12-24, throwaway workspace: the triggers and actions of
  `apps/zapier` with a Read and a Read and write key. A key finds its workspace;
  four rows added at once all land and are each told of once, from their second
  minute; a row restored from the trash is not new; a restricted database is
  closed to the key. **Waits for the owner's yes to Zapier's terms**, then for a
  Zapier account. **Not seen:** a meeting with notes (`MEETINGS_LLM_API_KEY`),
  and anything of Zapier itself.
- **KX-1**, stage, 2026-12-23: making a meeting, sending audio and pressing Stop
  twice still work. **Not seen:** any of its events arriving at a webhook. No
  endpoint can be made on stage while `SECRET_ENCRYPTION_KEY` is not set there
  (503), and `meeting.notes_ready` needs `MEETINGS_LLM_API_KEY` as well.
- **KX-2**, stage, 2026-12-23, throwaway accounts and made-up notes: a draft from a
  meeting and from an ordinary page; a page with no notes refused; the invitee
  offered, and in it only once pressed; changing, reading again after a reload,
  Copy, the mail app's link with both people, deleting. Another admin of the
  workspace, who can open the page, sees no draft and can't change or delete it;
  someone outside gets 404; an agent's token is refused by the API. With AI notes
  off a draft is still made, from the notes' own lines. **Not seen:** a draft a
  model wrote (`MEETINGS_LLM_API_KEY`), nor a real mail app taking the link.
- **KX-4**, stage, 2026-12-23, by the API and in the app, with a made-up meeting: the
  attendees' list with nobody ticked; a guest who was shared with reads the page, and
  its transcript only while that is ticked, not after Stop, nor while the workspace
  keeps transcripts to who recorded or has guests off. Until it is ticked their page
  shows nothing of a transcript. Someone not shared with reads neither. An editor
  stays one.
- **KX-5**, stage, 2026-12-24, by the API and in the app, with made-up events: the
  offer, the next one filed once it is agreed to, another series left alone, one held
  because others can read there and filed when that is agreed to, and forgotten (by
  the API). **Not seen:** a place that is gone, someone else's page, the template, a
  real calendar's events, or a phone.
- **KX-6**, stage, 2026-12-24, with made-up webhooks that nothing was posted to. **A
  channel could not be chosen until #268**: the edge kept back the request's body, as
  the route was not on its list, and the tests had called pages-worker directly. With
  it, in the app, for a recurring meeting: choosing a channel, "Paused" once its
  webhook was replaced, "Keep posting", and turning it off; for a teamspace the same
  by the API, and paused when it was made private. **Not seen:** a post arriving
  (`MEETINGS_LLM_API_KEY`, and a real webhook), so neither its text nor the log; the
  choice in a teamspace's settings; a phone.
- **KX-3**, stage, 2026-12-24, that it is off: no provider is offered, there is no Send
  and no word of it in Settings, and a send asked for by the API answers
  `not_connected` and leaves the draft. Changing, copying, the mail app's link and
  reading again after a reload work as before. **Not seen:** anything it does when
  it is on. Nothing has been sent through Google or Microsoft.

## Left over

- Sharing with an attendee takes about 4 seconds: three calls in a row, then every
  list is read again before the dialog closes. It could close before the lists.
- A guest who has a transcript open when it is stopped keeps the lines on the screen
  until the page is loaded again. The API refuses at once.
- Someone who can only view a page sees "Enter text or type '/' for commands" on an
  empty line. Not KX-4's; seen there.
- "Stop filing the others here" comes into the menu some 5 seconds after "File them
  there" is pressed.

## What the owner supplies

- `SECRET_ENCRYPTION_KEY` on stage, to see KX-1's events arrive at a webhook.
- `MEETINGS_LLM_API_KEY` on stage, for `meeting.notes_ready`, a draft a model wrote,
  and a post to Slack.
- A Slack incoming webhook, to see a post arrive.
- For KX-3: a Google client verified for `gmail.send`, an Entra app with
  `Mail.Send`, and their secrets (integrations-worker's runbook).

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
- **KX-2: the draft's row has a `state`**, for KX-3, which sends it.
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
- **KX-5: a place agreed to as private takes no more once others can read there**
  (`others_told`), until the member agrees to that.
- **KX-5: only a page the member made is moved.** A meeting can be recorded on
  someone else's.
- **KX-6: it is not an automation**, so a teamspace or a series has a channel of
  its own instead (`kx_note_rules`). It uses KU-6's channels, sender and scheduler.
  The log is shown where the channel is chosen.
- **KX-6: the points come from the Enhanced notes only**: decisions, then action
  items, then the rest. What the member typed themselves is not posted, nor the
  times in the transcript. Notes written without Enhance are not posted.
- **KX-6: a series is its member's own**, and is posted only when its page is
  where the whole workspace may read it: one filed in a closed or private
  teamspace is skipped. A closed or private teamspace's own managers may choose
  a channel for it.
- **KX-6: whoever chooses a channel agrees to who reads it then.** With a new
  webhook it may be another channel, and a teamspace can be made less open: either
  pauses the posts until the channel is chosen again. Replacing a webhook only to
  renew it pauses them too, as Keeper can't tell the two apart.
- **KX-6: a meeting that had notes before the channel was chosen is not posted**
  when they are written again.
- **KX-6: a series posts only from pages its member made.**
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
