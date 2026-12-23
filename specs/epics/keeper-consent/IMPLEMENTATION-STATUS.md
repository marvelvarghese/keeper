# keeper-consent (KW) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KW1 — everyone knows | In review | KW-1 #200, KW-2 |
| KW2 — a workspace's rules | | |
| KW3 — less to leak | | |

## What was verified on stage

Nothing yet: no part of this epic is merged.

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
- **KW-2: a stop also holds for another meeting its maker has for the same
  calendar event.** Without that, making a second one would start over. A
  meeting made without the event is not covered, and the page does not claim it.
- **KW-2: what the live session had not yet written down is dropped at the
  stop**, a few seconds at most. Audio already uploaded in chunks is still
  transcribed: it was recorded before the stop.
- **KW-2: a link's token is told once**, so the app asks for another after a
  reload that lost it. A meeting has 50 links at most, and all of them work.
