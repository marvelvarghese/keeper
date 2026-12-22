# keeper-transcripts (KV) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KV1 — who spoke, in which language | KV-1 shipped; KV-2 in review (the web and the server; the desktop app's half is its own pull request) | #187, #190 |
| KV2 — a transcript you can use | | |
| KV3 — speakers by name, and transcripts from elsewhere | KV-8 may be built: see the probe | |

## KV-1: what Nova-3 accepts (probed on stage, 2026-12-22)

`@cf/deepgram/nova-3` through meetings-worker's `AI` binding, with synthetic
speech: a scripted 71-second conversation of three voices, recorded by
Chromium's MediaRecorder with the app's settings, and encoded by the desktop
app's own encoder. The probe route is gone again (KV-2 removed it).

| Question | Answer |
|---|---|
| Browser WebM/Opus chunk | Accepted. 30 s in about 0.8 s |
| Desktop chunk (`keeper-audio`'s WebM) | Accepted |
| Several chunks as one request | **Yes, joined**: the Opus packets of every chunk written into one WebM file, in plain code, no ffmpeg. Chunks simply put end to end do not work: the model reads the first one and stops |
| Speakers over a whole recording | 3 of 3 found, every word given to the right voice (196 of 196 browser, 198 of 198 desktop), and the same numbers from start to end over 20 minutes (3,366 words; that file is the conversation repeated 17 times) |
| The longest request tried | 20 minutes, 4.6 MB, answered in 17 s. Longer was not tried |
| `multichannel` | Works: one transcript per channel of a stereo file |
| Key terms | A list works (`Orunbase` and `Zyntriq` spelled right; `Orin Base` and `Centric` without) |
| Languages | `es` right, and right again with `detect_language` and with `multi`. The answer does not say which language it detected. `es-MX` and unknown codes are refused (8007), so the provider sends the primary subtag and hands a language Nova lacks to Whisper |
| Audio it cannot read | Refused with 8007, not answered as silence |
| Cost | 472.7 neurons a minute billed, as documented: $0.0052 a minute, **$0.31 an hour** (Whisper: $0.03) |

Synthetic voices are cleaner and more distinct than people in a room, so the
speaker figures are a ceiling, not a promise. Whisper stays the default. It
gives word times, which KV-2 uses. **KV-8 goes ahead.**

## Departures from the design

- **KV-2: a chunk's activity is kept as its R2 object's metadata**, not in a
  column. It is needed exactly as long as the audio is and goes with it.
- **KV-2: the live session cuts its window where the other person starts**
  (once 1.5 s are buffered), and a batch segment is cut there by its word
  times. The design labels whole segments; one often holds both people.
- **KV-2: "Me" is written "The recorder" to other members.** The recorder is
  taken to be the member who made the meeting: when another member presses
  Record, the maker sees that member's words as Me. KV-4 stores who recorded.
- **KV-2: an activity the server cannot read costs the labels, not the chunk.**
