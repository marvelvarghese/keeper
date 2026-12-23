# keeper-consent (KW) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KW1 — everyone knows | Shipped | KW-1 #200, KW-2 #201 |
| KW2 — a workspace's rules | Shipped | KW-3 #202, KW-4 #203 |
| KW3 — less to leak | KW-5 shipped; KW-6 shipped, not tried in a real call | KW-5 #204 and #239, KW-6 #207 |

All of it was tried on stage only: nobody can sign in on prod yet (keeper-release,
KR1). There the deploys and the migrations (650, 660, 670) were checked.

## What was verified on stage

- **KW-1** (#200, 2026-12-23), with a throwaway account: recording a meeting with
  someone else invited offers the notice, Copy puts it on the clipboard, and
  Close takes it away. The workspace's and the member's own text, and the notice
  required for everyone, are saved and read back through the API.
- **KW-2** (#201, 2026-12-23): the copied notice has a link; opened signed out
  and without scripts it says who records and since when, and nothing of the
  meeting; Stop there ended the recording in the recorder's browser in under a
  second; a later chunk was answered 409 `recording_stopped`, and what was
  recorded before was transcribed. Not tried: the desktop and phone apps, and a
  recorder who is offline.
- **KW-3** (#202, 2026-12-23): a rule made in Settings blocked Record with the
  admin's words; a chunk sent anyway was answered 409 `recording_blocked`, and
  409 `recording_unconfirmed` under a rule that asks; recording went on once
  confirmed; a new block ended it after 28 seconds; every change was in the
  audit log. Not tried: rules on people from outside with a verified domain.
- **KW-4** (#203, 2026-12-23), with two throwaway members of one workspace: with
  notes and questions switched off in Settings, Enhance and a chat question were
  answered 403 `turned_off_by_workspace` and the page had no Enhance button;
  switched on, they got as far as the missing model key. With transcripts kept
  to who recorded, the other member got 403 for one they had read before, the
  recorder still read it, and it came back when the choice did. A builder could
  not change any of it; every change was in the audit log. Not tried: that
  notes, answers, the day and the points before a meeting really stop, and that
  a question over all meetings is refused, since stage has no
  `MEETINGS_LLM_API_KEY`; a viewer losing a live transcript; retention's daily
  deletion.
- **KW-5** (#204, 2026-12-23), with made-up numbers: a computer's voice read out
  a test card number and a phone number, and the real transcriber wrote both
  down with the setting off; turned on in Settings, the same audio became
  `[card number]` and `[phone number]`, and "12 people" stayed. The same when
  only the workspace asks for it, and the member's own box is then locked. In a
  transcript made on the device, a card number over two lines, an IBAN and an
  email address were hidden and "25000 in 2026" was not; in an import, a phone
  and a social security number. Live, neither the socket nor the store had any
  digit of the card number. **The phone number was only partly hidden live:**
  the audio was cut in its middle and the transcriber misheard it, so
  "my phone number is 4143" and "0, 1, 2, 3" stayed. After #239 (2026-12-23) the
  same audio and five other readings of it, three of them cut inside the phone
  number, left no digit of it or of the card in the store; "room 4143" and "12
  people" stayed. In the slowest, "four one" was seen live until the rest came.
  That mishearing did not happen again, so the two lines it left are covered by
  tests only. Not tried: a real voice, a
  language other than English, the desktop app's own transcripts.
- **KW-6** (#207, 2026-12-23): the app's side only. Recording with a tab's sound
  hands the notice over once, for that meeting and with its link; with the
  microphone alone it does not; without the extension the card is as before;
  when a stand-in for the extension did not know whether it was posted, the card
  said so. The extension was tried on a development machine, in Chromium, with a
  stand-in for Google Meet's page. **Not tried: a real Google Meet call,
  Firefox, and the browser's own question for access.** These need a person with
  a Google account.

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
- **KW-3: a rule has one condition**, not several at once: two rules do what
  "or" would, and nobody has asked for "and".
- **KW-3: "from outside" is anyone who is neither an active member nor on one of
  the workspace's verified domains (KT-6)**, and anyone whose address the
  calendar hides. A workspace with no verified domain counts a colleague who is
  not a member as outside.
- **KW-3: a confirmation is a row for the meeting and the rule**, not on the
  session. One given before the rule last changed is asked for again, but not of
  a recording already under way: a "confirm" rule is about starting. What is
  confirmed is the wording that was read (its `version`).
- **KW-3: a rule made while a meeting records ends it within a minute** when it is transcribed live, with
  the next 30-second chunk and up to a minute when not, and the app then stops it: what was taken before stays. The rules can be read by
  owners and admins only; a member sees the message of the one that applies.
- **KW-3: a recording made offline that a rule asks to confirm is refused like a
  blocked one**, unless the app had the rule from before and could ask. The app
  says so before it records when it could not check.
- **KW-3, known limits.** Rules go by the title and by the event as it was when
  the note was made. A member who renames the page, or starts a note without
  the event, gets round them; a "no calendar event" rule covers the second. A
  guest list the calendar withholds altogether cannot be judged; one of 100 or
  more, the most a meeting keeps, counts as having someone from outside. The
  settings screen says the first two, as KW-B asks.
- **KW-3: a live session goes on when the rules cannot be read**, and asks again
  within a minute; its uploads are refused meanwhile (503, tried again).
- **KW-3: rules do not cover a transcript brought from elsewhere** (KV-7): that
  is not recorded here.
- **KW-4: the choices are columns of `kg_workspace_prefs`**, not of KT-5's
  `kp_workspace_settings`, and there is no internal route to pages-worker.
  Everything they govern is in meetings-worker, which already keeps the
  workspace's retention there, so a choice holds at once, not within a minute.
- **KW-4: the longest life of a transcript is KV-6's workspace retention.**
  There is no second setting for it. It is null, which keeps transcripts,
  until an owner or admin chooses.
- **KW-4: "AI off" is two switches.** *Write notes* stops Enhance, automatic
  notes and the model's brief of the day (Home then shows the one put together
  without a model), and the points a model writes in a meeting's brief (KE-6).
  A day or points it wrote before are not shown while it is off; both are
  kept, and come back when it is on. *Answer questions* stops Ask and new questions to the
  chat (KH-1); an answer already under way ends as it would. What the chat reads
  must ask `mayReadTranscript` once it reads transcripts (KH-2).
- **KW-4: transcripts kept to "who made or recorded the meeting"** means its
  maker and the first to record it. Someone who goes on with another's recording
  is not a second recorder. An imported transcript, and one from before
  recorders were noted (KV-3), is its maker's alone. People already watching a
  live transcript stop hearing it within a minute.
- **KW-4: answers already given stay** (the owner's decision, 2026-12-23): notes
  and chat answers written before a workspace kept its transcripts to who
  recorded keep what they quoted. The setting says so.
- **KW-4: `snapshots` is stored and can be set through the API, and is not in
  Settings**: nothing takes a picture yet, and a switch for nothing would be
  untrue. KY-1 reads it and shows it.
- **KW-4: "who may share transcripts" is who reads them.** A transcript has no
  sharing of its own: it goes with its page. `recorder` keeps it to who made or
  recorded the meeting, in the panel, live, through Enhance, Ask and agents.
- **KW-4: every change to these, to retention and to the notice is in the audit
  log**, also those KV-6 and KW-1 made without an entry.
- **KW-5: hiding is off until chosen**, by a member for the meetings they make or
  record, or by an owner or admin for everyone. Transcripts already stored are
  not changed, nor are notes people write themselves.
- **KW-5: what is looked for:** cards (Luhn and the issuer's prefix; or 8 digits
  or more just after the word "card", since a misheard digit fails the check),
  their security codes, IBANs, US social security numbers, phone numbers, email
  addresses, and numbers just after "account", "routing", "passport" and the
  like. An order number of 16 digits stays unless it happens to pass. Now and
  then an ordinary number goes: ten digits said in pairs from "05" on look like
  a phone number.
- **KW-5: a number is found across lines**, with "okay" or "um" between its
  parts, and by what was said in the 45 seconds before; it may itself take two
  minutes to say. Live, each line is stored and shown at once, with "…" where it
  ends in a number of three digits or more, and is put right when something
  follows, or nothing does for 8 seconds. A piece of a number is hidden from five
  digits on where the audio is cut (`[number]`), or from three when what was said
  before tells what it is; up to four can stay, and an unbroken group of six.
  Live, the audio is cut every few seconds and the transcriber can mishear what
  is cut, so there such a piece of three digits or more goes at the end of every
  line, and the piece the next line begins with goes too ("my phone number is
  4143", "I'm, I'm, 0, 1, 2, 3."). It must follow words that say it is one; a
  piece after other misheard words still stays.
- **KW-5: "…" stays for good** where the recording is stopped by a participant or
  refused, or the live session restarts, just after a number: it was not known
  yet whether it was one to hide.
- **KW-5: names from Google Meet (KV-9) and from an import pass through too**: a
  caller's name can be their number. Two such callers then share one label.
- **KW-5: while the setting cannot be read, nothing is stored**; the audio is
  transcribed again later.
- **KW-5: the audio itself is not touched.** The transcription provider hears it,
  and it is deleted as before. A transcript made on the device passes through
  on the server: until then the device's own screen, and its queue when
  offline, have it as it was said.
- **KW-6: turned on in the extension, once for all meetings.** Its popup has the
  switch, beside KV-9's for names. Both need the same access to Google Meet's
  pages, so having it no longer means names are on: each is a choice of its own,
  and turning on one never turns on the other. Then the notice is posted when a
  recording starts for which the app offers it, once a meeting.
- **KW-6: only a recording that hears a call hands its notice over**: with a
  tab's or the computer's sound, or started from a call the desktop app noticed.
  A meeting in a room would otherwise tell whoever is in the Meet call that
  happens to be open. So one recorded with the microphone alone is not posted,
  also when it is of that call; Copy is there. A Zoom call recorded while one
  other Meet call is open still posts there.
- **KW-6: it never says "posted" unless Meet took the message.** When that is not
  known it says so, also after a reload, and does not try again.
- **KW-6: only when exactly one Meet call is open in that browser.** With two it
  does not guess. A call in another browser or in an app gets nothing, and the
  card says so beside Copy.
- **KW-6: Meet is known by its page**, which Google can change at any time and
  which is not a public interface: the icon names of its buttons and the field a
  message is written in. When they are not found, the card says it was not
  posted. Tried only on a stand-in for that page, not yet in a real call.
- **KW-6: the extension is not in the stores** (KU-8), so today this reaches
  only who loads it unpacked. The store listing must name the optional access.
