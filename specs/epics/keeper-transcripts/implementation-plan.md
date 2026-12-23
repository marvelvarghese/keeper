# keeper-transcripts — implementation plan

Milestones land in order unless the sequencing note says otherwise. Each task
is one pull request, as `docs/keeper/STATE.md` §5 describes, with its contract
in `tasks/`. A milestone is done when its list is true on stage and its parity
rows are verified on prod, recorded in `IMPLEMENTATION-STATUS.md` and the
parity ledger.

## KV1 — who spoke, in which language

The probe comes first because it decides KV-8. Me and Them need no new
provider, so they land whatever it finds.

**Done when**
- on stage, a recorded call labels at least 95% of segments Me or Them
  correctly in a scripted two-person test with headphones
- a member sets Spanish for one meeting and gets a Spanish transcript; a
  vocabulary term is spelled as they wrote it
- the Nova-3 probe's results (WebM, diarization, languages, cost) are written
  in the status file

**Tasks**
- KV-1: A Nova-3 transcriber exists behind MEETINGS_STT_PROVIDER, and a probe
  records what it accepts from Keeper's recorders.
- KV-2: Every segment of a two-source recording says Me or Them.
- KV-3: A member sets a language and a vocabulary, and an admin a workspace
  vocabulary.

## KV2 — a transcript you can use

Mostly the panel and the sweeper. Automatic notes need the model key (KG-C) to
be verified.

**Done when**
- a member finds a word in a two-hour transcript, copies it with speakers, and
  deletes the transcript; search and chat no longer find it
- with automatic notes on, notes appear within two minutes of Stop without a
  click
- a photo of a whiteboard dropped on the page is reflected in the notes

**Tasks**
- KV-4: The transcript panel searches, copies, names speakers and deletes.
- KV-5: Notes write themselves when a recording ends, and read the page's
  images.
- KV-6: Transcripts are deleted after the time the member or workspace chose.

## KV3 — speakers by name, and transcripts from elsewhere

KV-7 stands alone. KV-8 to KV-10 each depend on something outside the epic, and
none blocks the others.

**Done when**
- a pasted or uploaded .vtt becomes a meeting page with a transcript and notes
- an in-person recording with three people has three speakers, stable from
  start to end
- a Google Meet call shows participants' names against their words

**Tasks**
- KV-7: A member turns a transcript they already have into a meeting page.
- KV-8: An in-person recording tells its speakers apart from start to end.
- KV-9: Names from Google Meet reach the transcript through Keeper's browser
  extension.
- KV-10: Names from the Zoom and Teams desktop apps reach the transcript.

## Sequencing note

KV1 before KV2 and KV3. KV-1's probe decides KV-8. KV-9 waits for KU-8's
extension and KV-10 for signed desktop builds (KN-7); neither holds up the
epic. Checking KV-5 needs the owner's `MEETINGS_LLM_API_KEY` (KG-C). KV-1,
KV-2, KV-4 and KV-8 touch where audio and transcripts live and get the review
STATE.md §5 asks for.
