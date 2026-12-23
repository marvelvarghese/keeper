# keeper-transcripts — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KV-A — Nova-3 may not take Keeper's audio (RISK)

Cloudflare lists Opus as an encoding and does not mention WebM, the browser's
container. KV-1 tests it before anything depends on it. Whisper keeps working
whatever it finds; the loss would be KV-8.

## KV-B — audio kept until Stop (SETTLED)

A room recording cannot be split into speakers from 30-second pieces. Audio is
kept until the pass ends, 24 hours at most, only for one-source recordings.
Revisit if a provider can carry speakers from one request to the next. As
built, a recording nobody stops is held 24 hours from its last chunk.

## KV-C — echo makes the mic hear the call (RISK)

Without headphones both sources are loud. The call wins ties, and the test in
KV-2 includes a run without headphones. A wrong Me is worse than no label, so
unclear is null.

## KV-D — names read from another product's screen (RISK, mitigated)

Meet, Zoom and Teams change without notice. Fallback to Them, a server switch
per app, and nothing else depends on it. Check each vendor's terms before KV-9
and KV-10 ship.

## KV-E — automatic notes cost tokens for meetings nobody reads (SETTLED)

On by default: the owner decided so on 2026-12-23. It is what makes Stop the
last click. It uses the workspace's `meeting.llm_tokens` cap, a member can turn
it off for their own recordings, and off by default is one line. Revisit if the
cost of notes nobody opens shows.

## KV-F — deleting a transcript that notes cite (ACCEPTED)

Notes link to moments ([00:41]). After deletion the link says the transcript
was deleted.
