# keeper-transcripts — design

## 0. What exists

- `Transcriber` (`apps/meetings-worker/src/stt/transcriber.ts`): options are
  language and content type; segments may carry `speaker`, and no provider
  sets it. Batch is `@cf/openai/whisper-large-v3-turbo` over 30-second chunks.
  Live is `whisper-window`.
- The web mixes mic and tab into one mono track (`lib/meetings/capture.ts`);
  the desktop sums per-source buffers (`keeper-audio/src/mix.rs`).
- `kg_meetings.language` is passed to the provider and nothing sets it.

## 1. Me and Them

Both capture paths see each source before the mix. Each measures loudness per
100 ms and sends, with a chunk, the intervals a source was active:

```
activity: [{ from_ms, to_ms, source: "mic" | "call" }]
```

The server gives a segment the source active for most of it: `mic` is `me`,
`call` is `them`. Speakers without headphones leak the call into the mic, so
when both are active the call wins unless the mic is clearly louder. When it
cannot tell, the label is null. A single-source recording (a phone on a table)
sends no activity and gets no labels.

This works with any provider and costs a few hundred bytes a chunk. Rejected:
stereo audio with the provider's `multichannel`. It ties the label to one
vendor, and Whisper would hear the mix anyway. KV-1 still records whether it
works, as a fallback for overlap.

## 2. The provider

`NovaTranscriber` calls `@cf/deepgram/nova-3` on the AI binding meetings-worker
already has. Cloudflare documents `diarize`, `keyterm`, `language`,
`detect_language` and `multichannel` for it. Its price is $0.0052 a minute over
HTTP against $0.0005 for Whisper: about $0.31 and $0.03 an hour. So Whisper
stays the default, and Nova is used where it earns it: the final pass over a
room recording (§5), and languages or vocabularies where the probe shows it
better.

`TranscribeOptions` gains `keyterms` and `diarize`. Whisper gets the terms as
`initial_prompt`, cut to its limit.

## 3. Language and vocabulary

```
kg_vocabulary (org_id, user_id NULL for the workspace, term, position)
kg_member_prefs + language, auto_enhance, transcript_days
```

Order for language: the meeting, the member, detection. Terms are cleaned of
line breaks and capped at 60 characters. They go to the speech provider, and
to Enhance as a list of spellings inside the untrusted-data block.

## 4. Using a transcript

- Speakers: `kg_transcript_segments.speaker` holds a key (`me`, `them`, `s1`…).
  `kg_meeting_speakers (meeting_id, key, name, source, row_id NULL)` holds the
  name; `source` is member, app or calendar, and a member's name always wins.
  `row_id` is for keeper-knowledge.
- Delete and retention share one function: segments, `kg_search_docs` and its
  FTS rows, speaker names, in one batch. The notes stay.
- Automatic notes: whoever transcribes the last chunk (the request's background
  work or the 2-minute sweeper; there is no queue) starts one Enhance with a key
  derived from the recording, so a second start finds it done.
- Images: `NotesModel` takes parts (text or image). Up to 10 page images, read
  from R2 through pages-worker's file access check, scaled by the app at upload.

## 5. The final pass

A room recording has one source, so only the model can separate speakers, and
its numbers restart with each request. One request must therefore cover the
whole recording. For recordings with one source, chunks stay in R2 until Stop;
the pass runs, labels replace the live ones, and the audio is deleted. This
changes KG §2 and §13 (each chunk deleted once transcribed), so the notice
before the first recording says it. The sweeper deletes anything older than 24
hours after Stop, whatever happened to the pass.

A transcript made on the device sends no audio, so it gets no final pass and
keeps Me and Them only.

How several chunks become one request is KV-1's question: browser chunks are
separate WebM files and may not join. If there is no clean way, KV-8 is
dropped rather than built on ffmpeg in a container.

## 6. Names from the meeting app

The input is the same for both: `{ at_ms, name }` when the active speaker
changes, on the socket the live transcript uses. A name is matched to `them`
segments by time.

- **Meet**: the KU-8 extension reads the page the member is in.
- **Zoom, Teams**: the desktop app reads the accessibility tree. macOS asks
  for a permission; Windows does not.

Both read another product's screen and will break. So labels fall back to
Them, a server flag turns an app off, and no other feature may require names.

## 7. Import

`.vtt` and `.srt` are parsed in meetings-worker by a small parser; plain text
with `Name:` lines gets speakers without times. The page is made as any
meeting, with `source = import`, and no audio.

## 8. Out of scope

Recognising a voice across meetings, translation, editing transcript text,
importing audio files.
