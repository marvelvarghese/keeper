# keeper-consent (KW) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KW1 — everyone knows | In review | KW-1 #200, KW-2 |
| KW2 — a workspace's rules | | |
| KW3 — less to leak | | |

## What was verified on stage

- **KW-1** (#200, 2026-12-23), with a throwaway account: recording a meeting with
  someone else invited offers the notice, Copy puts it on the clipboard, and
  Close takes it away. The workspace's and the member's own text, and the notice
  required for everyone, are saved and read back through the API.

## Departures from the design

- **KW-1: a workspace that requires the notice has it offered at every
  recording**, not only at those with an event or a call: the app cannot tell
  who is in the room. Offered, not pasted: nothing checks that it was.
- **KW-2: a link has no `session_id` and no `ended_at`.** A meeting is recorded
  once (Stop is final for the recorder too), so the meeting is the session and
  its state says when the link is dead. `stopped_by_participant` is a time,
  `stopped_at`.
- **KW-2: for a day after someone stopped it, the page says so** instead of
  answering 404 at once, to everyone with one of its links. It names no one.
- **KW-2: a stop also ends any other meeting its maker has for the same
  calendar event**, and holds for one made later. Without that, making a second
  one would start over. A meeting made without the event is not covered, nor is
  a colleague's own recording of the same call, and the page claims neither.
- **KW-2: what had not reached the server at the stop is not kept**, also when
  it was recorded before it: the live text not yet written down, the chunk in
  the making (30 seconds at most online), and all of a recording made offline.
  The server cannot tell when audio was recorded, and does not take the
  device's word. Chunks already uploaded are still transcribed.
- **KW-2: nothing ends a recording whose device died**, so the page says "was
  recording" once nothing has come for five minutes, and a link silent for 24
  hours is dead.
- **KW-2: a limit per token holds for reading only.** On Stop it would let one
  person with the link keep the others from stopping.
- **KW-2: a recording with no live socket learns of a stop within 10 seconds**
  by asking; one whose device is offline, when it is back.
- **KW-2, known gap:** chunks a desktop app left on disk when it crashed in a
  meeting that was then stopped stay there until sign-out. They are never sent.
- **KW-2: a link's token is told once**, so the app asks for another after a
  reload that lost it. A meeting has 50 links at most, and all of them work.
