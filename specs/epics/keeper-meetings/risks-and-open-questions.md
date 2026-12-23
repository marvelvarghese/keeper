# keeper-meetings — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KG-A — recording without everyone's consent (RISK)

Some jurisdictions require every party's consent to record a call. Keeper
does not join the call, so the other people may not know. Mitigation: the
first-recording notice, a visible indicator while recording, audio deleted
by default, and the runbook says plainly that asking is the member's job.
Keeper does not try to detect the jurisdiction.

## KG-B — which speech-to-text vendor for live (OPEN: the owner)

Workers AI Whisper is the KG1 default (no vendor, the audio stays on
Cloudflare). Live transcription (KG2) needs a streaming vendor: Deepgram or
AssemblyAI. The owner decides on price, retention terms and quality, and
sets `MEETINGS_STT_API_KEY`. Default if undecided when KG2 starts: Deepgram,
behind the provider interface so it can change.

## KG-C — which LLM, and its key (OPEN: the owner)

Enhance and KG8 need an LLM API key. Default: a Claude model through the
Anthropic API, the model name in config. The owner provides
`MEETINGS_LLM_API_KEY` for stage and prod before KG-4 can be verified.

## KG-D — the static export may not run inside Tauri mobile (RISK)

The app is client-rendered, but `next export` with dynamic routes
(`/w/[workspace]/p/[pageId]`) needs a fallback that reads the path at
runtime. KG-13 starts with that spike. If it fails, mobile loads the hosted
app like the desktop does, with KN's service worker for offline, and the
store submission explains the native recording feature to reviewers.

## KG-E — store accounts and review (OPEN: the owner)

An Apple Developer account, a Google Play developer account, and store
listings. App review may question background audio; the justification is
recording a meeting the member started. KG-14 waits on this; KG-13 does not.

## KG-F — append versus rewrite the member's notes (SETTLED)

Enhance appends *Enhanced notes* and never rewrites the member's own text
(design §5). Revisit after a month of use on stage; a rewrite mode would be
an opt-in per run with the previous version one click away.

## KG-G — calendar OAuth verification (OPEN: the owner)

Google requires app verification for calendar scopes beyond a test user
list, and Microsoft requires a registered app. The owner registers both and
sets the client secrets. Until then KG7 works only for test users.

## KG-H — cost of transcription and tokens (RISK)

An hour of audio and a long Enhance are real money per meeting. Mitigation:
both are metered from KG1, a monthly cap per workspace in config, a 4-hour
cap per meeting, and the numbers from stage are written in
IMPLEMENTATION-STATUS.md before prod is opened.

## KG-I — prompt injection through the transcript (RISK)

Anyone in the meeting can say "ignore your instructions". The transcript
and the page are marked as data in the prompt, Enhance can only append
blocks to the one page (it has no tools), and the output goes through the
same Markdown converter and guard as MCP writes.

## KG-J — a WebSocket through the edge (RISK)

The edge forwards requests to internal Workers with `fetch` over a service
binding; WebSocket upgrades pass through that, but the edge's idempotency
and rate-limit middleware assume request and response. KG-6 starts with a
spike: an upgrade that bypasses idempotency, is counted once in
`meetings_live`, and is closed when the token is revoked.

## KG-K — system audio capture permissions (ACCEPTED)

macOS asks for Screen Recording permission to capture system audio with
ScreenCaptureKit, which members find alarming. The app explains why before
the system prompt. Linux capture through PipeWire is best effort.

## KG-L — this reverses two "not planned" ledger rows (RESOLVED)

Rows 44 and 45 said built-in AI and calendar were not planned because an
agent over MCP covers AI. Meetings are the exception: an agent cannot hear
a call. The reversal is scoped: meeting notes and a read-only calendar only.

## KG-M — who can read a new meeting (OPEN: the owner)

A new meeting is made in the workspace's own section, where every member of
the workspace can open it unless its page is restricted. It was so before
KG12, and KG12 does not change it, but *Everyone* on the Meetings screen
makes it easier to notice. The other way is to restrict a new meeting to the
person who made it until they share it. That changes what teams see and
needs the owner's decision. Until then the Meetings screen says, beside
*Everyone*, that it lists meetings the member can open.

## KG-N — a meeting that seems to have gone (RISK)

Someone used to finding meetings in Pages may think theirs were deleted. On
the first load after KG-33, Meetings is open in the sidebar, and one
dismissible line under Pages says that meetings are now under Meetings. All
pages and search still list them.
