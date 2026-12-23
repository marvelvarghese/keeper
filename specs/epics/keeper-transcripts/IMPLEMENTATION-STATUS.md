# keeper-transcripts (KV) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KV1 — who spoke, in which language | Shipped | #187, #190, #191, #192 |
| KV2 — a transcript you can use | Shipped; KV-5 is dormant without the LLM key | #193, #194, #195 |
| KV3 — speakers by name, and transcripts from elsewhere | KV-7, KV-8 and KV-9 shipped; KV-9 is off on prod until it is tried in a real call; KV-10 waits for signed desktop builds | #196, #197, #198, #199, #209 |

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
| Word times | On time with no language given (English). About 0.8 s late whenever a language is named or detected, while the speakers' turns are not: found in KV-8, not in the probe |
| Key terms | A list works (`Orunbase` and `Zyntriq` spelled right; `Orin Base` and `Centric` without) |
| Languages | `es` right, and right again with `detect_language` and with `multi`. The answer does not say which language it detected. `es-MX` and unknown codes are refused (8007), so the provider sends the primary subtag and hands a language Nova lacks to Whisper |
| Audio it cannot read | Refused with 8007, not answered as silence |
| Cost | 472.7 neurons a minute billed, as documented: $0.0052 a minute, **$0.31 an hour** (Whisper: $0.03) |

Synthetic voices are cleaner and more distinct than people in a room, so the
speaker figures are a ceiling, not a promise. Whisper stays the default. It
gives word times, which KV-2 uses. **KV-8 goes ahead.**

## What was verified on stage

- **KV-2 (2026-12-22).** The scripted two-person call, through the public API
  with the activity the app's own capture measured: 17 of 17 segments right
  with headphones, 17 of 17 with the call echoing into the microphone, and 17
  of 17 live. The same call as one source has no labels. Not tried: a real
  call between people, and a call recorded with the desktop app, whose half
  is checked by its own tests on Linux, Windows and macOS only.
- **KV-3 (2026-12-22).** With `Orunbase` and `Zyntriq` in the two
  vocabularies, Whisper writes both right; without, the same chunk gave
  "Oran Base" and "Zintric". A Spanish meeting is right with the language set
  and with it detected. The limits hold. The settings and the transcript
  panel were looked at in a browser. Not tried: the language menu of one
  meeting in the browser (its request was).
- **KV-4 (2026-12-22).** Through the API and in a browser: "Them" named
  Priya for the whole meeting, the copied text carries it, search counts and
  steps through its matches, a delete empties the transcript for good, a
  second one keeps the first time, and a meeting still recording answers 409.
  Not tried: Enhance, Ask and MCP with a named speaker (tests only), and a
  transcript of more than 500 lines in the browser.
- **KV-5: not verified.** `MEETINGS_LLM_API_KEY` is not set on stage, so no
  notes can be written there, automatic or not. What was seen: the setting,
  and that a recording of over a minute then ends ready, with no run and no
  error.
- **KV-6 (2026-12-22).** A member's 30 days and then the workspace's 7 move
  the date a transcript will go, a value not offered is refused, and the
  settings and the panel's line were looked at in a browser. Not tried: an
  actual expiry on stage, which takes a day at least (tests only).
- **KV-7 (2026-12-22).** Through the API: WebVTT with two voices, SubRip, and
  20,000 lines of `Name: words` in 2.8 s; a PDF, an empty text and one over
  2 MB each say why, and make nothing. In a browser: a refused file, then a
  `.txt` that opens as a page with its speakers and no times. Search finds a
  word near the end of a two-hour transcript. Not tried: Enhance and Ask on an
  imported meeting (no LLM key on stage).
- **KV-8 (2026-12-22).** The scripted three-voice recording, one source:
  three speakers, 15 of 15 segments right, labelled 9 to 17 s after Stop; the
  same through the app in Chromium with that recording as its microphone, and
  the new notice was seen. Thirty minutes of it (75 chunks): with the meeting
  set to English, 3 speakers and 375 of 375 segments right in 69 s; with the
  language detected by Nova, the same person became three speakers now and
  then (5 in all, 44 of 405 segments under a second label for them). So the
  pass now looks for English first, and with nothing set those thirty minutes
  give 3 speakers and 375 of 375 in 80 s. Not tried: people in a room, other
  languages over a long recording, and more than 30 minutes.
- **KV-9 (2026-12-23), without a real Google Meet call.** The scripted
  three-voice call, microphone and call apart. Through the API, with who spoke
  beside each chunk: 17 of 17 lines right, seven Me and ten by name. The same
  recording without names, and with a header that cannot be read: the ten say
  Them, and nothing else changes. In the app in Chromium, with the built
  extension and a page made to the description of Meet's: lines say Them
  during the call, the panel says names come when it ends, and then all 15
  lines are right. The preferences answer `meetNames: true` on stage. The
  extension had its access to Meet from its manifest there: Chrome's own
  question, asked from the popup, was not tried.

## Departures from the design

- **KV-2: a chunk's activity is kept as its R2 object's metadata**, not in a
  column. It is needed exactly as long as the audio is and goes with it.
- **KV-2: the live session cuts its window where the other person starts**
  (once 1.5 s are buffered), and a batch segment is cut there by its word
  times. The design labels whole segments; one often holds both people.
- **KV-2: "Me" is written "The recorder" to other members.** The recorder is
  taken to be the member who made the meeting: when another member presses
  Record, the maker sees that member's words as Me. KV-3 stores who recorded.
- **KV-2: an activity the server cannot read costs the labels, not the chunk.**
- **KV-3: the workspace's vocabulary is written by whoever may manage meeting
  templates** (`meeting.template.manage`: owners and admins), not under an
  action of its own.
- **KV-3: `kg_vocabulary` marks the workspace's list with an empty `user_id`**,
  not NULL: SQLite lets a primary key repeat a NULL.
- **KV-4: Enhance refuses once the transcript is deleted while the notes made
  from it are on the page** (409 `transcript_deleted`): it would replace them
  with notes made from less. Without them it works from the member's own notes.
- **KV-7: an imported meeting has no start time**, as the text does not say
  which day it was; lists show when it was brought in, and retention counts
  from then. It gets no automatic notes. `source = import` is on its segments,
  not on the meeting.
- **KV-8: the pass replaces the transcript, not only its labels.** The live
  and batch segments are cut every few seconds, across speakers; labels laid
  over them would name the wrong person at each change. The new text stands
  only if it is at least 70 % as long and reaches the end.
- **KV-8: the app says a recording has one source** (`?sources=1`). The design
  took it from the absence of activity, but an older desktop build recording a
  call sends none either.
- **KV-8: recordings of more than 32 MB**, about two hours and twenty minutes,
  get no pass: the Worker holds the whole of it in memory.
- **KV-8: a change of speaker inside a sentence is moved to the sentence's
  end** when one is within 1.5 s, because of those late word times.
- **KV-8: Whisper is asked whether the recording is English** at three places
  in it, when no language is set, and if so Nova's English model hears it.
  The multilingual one splits a voice in a long recording and is late.
- **KV-9: names go beside the chunks, not on the live socket.** They reach a
  recording made offline too, and need no new access for the extension, whose
  session may only save pages. During the call lines say Them; names are there
  when the transcript is.
- **KV-9: the extension is asked by the recording page** and reads nothing
  otherwise. So names need the recording to be in the same browser as the
  call: a call recorded by the desktop app gets none.
- **KV-9: `MEETINGS_NAMES` is `off` on prod.** Meet's page is known only from
  how it is described; the extension was tried in Chromium against a page made
  to that description. The web clipper's runbook has the test for a real call.
- **KV-9: vendor terms (KV-D), read 2026-12-23.** Google's terms (effective
  2026-07-30) and Meet's acceptable use policy say nothing about extensions a
  participant installs. The nearest clauses are on automated access against
  machine-readable instructions, reverse engineering, and other people's
  privacy. This is a reading, not legal advice: the owner decides before it is
  published.
- **KV-9: after a chunk that never arrived, lines heard live stay Them.** The
  live clock counts the sound that chunk had and the chunks' own does not, so
  a name could land on the next person. Lines made from chunks are named.
