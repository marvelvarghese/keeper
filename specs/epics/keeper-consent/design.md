# keeper-consent — design

## 0. What exists

One notice before a workspace's first recording, and an indicator while
recording (KG §13). No rule is checked and no participant can see anything.
Speech reaches the server three ways: chunk uploads, the live socket, and text
transcribed on the device. Every check here covers all three.

## 1. The notice

When a recording starts with an event that has other attendees, or a detected
call, a small card offers: *"I'm using Keeper to take notes. It records audio
to write a transcript, and the audio is then deleted. See or stop it: <link>."*
*Copy* puts it on the clipboard. The text is the workspace's, else the
member's, else ours. It must stay true: if KV-8 keeps audio until Stop, "then
deleted" still holds.

## 2. The participant page

```
kw_session_links (token_hash, org_id, meeting_id, session_id, created_at, ended_at, stopped_by_participant)
GET  /v1/public/recordings/{token}        who, since when, what is kept
POST /v1/public/recordings/{token}/stop
```

22 base62 characters, stored hashed, on the edge's signed-out facade like
public pages. The page shows the recorder's name and the start, and nothing of
the meeting. It needs no script to read, and asks once before stopping.

Stop ends the session. Later chunks and socket frames answer `409
recording_stopped`, the app stops its capture, and that meeting cannot be
recorded again by that member. What was transcribed stays; the page says so
and tells the participant to ask the recorder to delete it.

Anyone with the link can stop it, including someone being a nuisance. The other
way, asking people to identify themselves, collects data to protect data.

## 3. Rules

```
kw_rules (id, org_id, action, conditions JSON, message, position, updated_by)
  action      warn | confirm | block
  conditions  outside attendee | domain in … | title contains … | no event
```

One function, `mayRecord(meeting, event, member)`, is called when a session
starts, on each chunk with the answer cached for a minute, and when the event
changes. The strictest matching rule wins. `confirm` is an acknowledgement
stored on the session.

The server cannot see who actually joined, only who was invited, and it cannot
stop another app from recording. Settings says both.

## 4. Workspace settings

New columns on KT-5's `kp_workspace_settings`: `transcript_max_days`,
`ai_notes`, `ai_chat`, `snapshots`, `transcript_sharing`. meetings-worker reads
them through one internal pages-worker route, cached for a minute.

## 5. Hiding numbers

A pure function in meetings-worker between the provider and the store, for
batch, live and import. Cards need a Luhn check and IBANs their checksum;
runs of spoken digits ("four two four two") are joined first. A match becomes
`[card number]`. The live text sent back to the app passes through it too.

Interim live text can show part of a number before it is complete; with hiding
on, a trailing run of digits is held back until the segment is final.

On-device transcripts (desktop) arrive as text and pass through the same
function on the server.

Rejected: letting the owner reveal the original, as Granola does. It means
storing it. Also rejected for now: a model to find names and addresses, which
would send the text out in order to protect it.

## 6. Out of scope

A camera watermark (a virtual camera driver per platform), links written into
calendar invites (needs write access to calendars, and an admin's approval),
a bot in the call, advice on any country's law.
