# keeper-followup (KX) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KX1 — the follow-up | KX-1 and KX-2 live; KX-4 in review | #237, #243 |
| KX2 — it files and posts itself | | |
| KX3 — other tools | | |

## Checked on a deployed environment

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
- **KX-1: the automation trigger *notes are ready* comes with KX-6.** Automations
  belong to a database today (KU-4); one on a teamspace or a series has nothing
  to do until it can post somewhere.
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
