# @saas/web-console-next

The Keeper app: a notes-and-databases workspace in Notion's layout, under its
own name and mark. Next.js 15 (App Router) delivered on Cloudflare Workers by
[opennextjs/cloudflare](https://github.com/opennextjs/opennextjs-cloudflare).
The component keeps the name it had as the baseline's console; nothing of that
console's screens remains.

It is client-rendered and talks only to `api-edge`, cross-origin, with a bearer
token, through `@saas/sdk`. Nothing authenticates on the server.

## Screens

| Address | What it is |
|---|---|
| `/` | Redirects: signed out to `/login`; signed in to the last workspace's Home |
| `/login` | Sign in: an email, then the code sent to it (six or eight digits, as the API says); a button per configured OAuth provider |
| `/auth/callback` | Where an OAuth sign-in returns (the token arrives in the URL fragment) |
| `/welcome` | First run, shown once after a person's first sign-in: name the workspace, or skip |
| `/invite/[token]` | Where an invitation's link opens: sign in if needed, then "Join <workspace>" |
| `/create-workspace` | A name and Continue: for an account with no workspace, and from the switcher |
| `/w/[workspace]/home` | Home, inside the frame, one column (KP-10): the write field, today (the brief and the next meeting), to do today, recent pages |
| `/w/[workspace]/p/[pageId]` | A page: icon, title and the BlockNote editor; read-only while in the trash. A page that holds a meeting also shows the meeting bar (Record, Stop, Transcript, Enhance) and the transcript panel |
| `/w/[workspace]/…?settings=account\|workspace\|members` | Settings, a dialog over any screen |

The frame (`src/components/app/app-frame.tsx`) is the sidebar (workspace
switcher, New note, Search, Home, New meeting, Favorites, the page tree, Trash, Settings, Invite
members; collapsible, a drawer under 768px), the top bar, quick find (cmd-K),
New note and Settings (cmd-,).

## Layout of the source

- `src/app` — routes. A page is a server component that sets the title and
  renders one client screen.
- `src/components/app` — the frame. `src/components/auth` — the screens before
  it. `src/components/home`, `src/components/settings`.
- `src/components/ui` — the local primitives (Radix + Tailwind), styled only
  through the tokens in `src/styles/globals.css`.
- `src/lib` — the wire (`session.tsx`, `api.ts`, `query.ts`, `app-config.ts`)
  and the app's rules as plain, dependency-free `.ts` files (`landing.ts`,
  `redirect.ts`, `roles.ts`, `members.ts`, `invite.ts`, `nav.ts`,
  `settings-link.ts`, …),
  unit-tested in `tests/web-console-next`.

## Pages

- `src/components/pages` — the sidebar's tree, favorites and trash
  (`sidebar-pages.tsx`, `trash-popover.tsx`), the page screen
  (`page-screen.tsx`), and `use-pages.ts`: the shared queries and the
  optimistic actions (create, rename, move, trash, restore, purge, favorite).
- `src/components/teamspaces` (KT-3) — the sidebar has one section per
  teamspace the person is in, then the workspace's own pages; the directory,
  a teamspace's settings and "Move to" are dialogs. What each one offers is
  decided in `src/lib/teamspaces.ts`, and the API enforces it.
- `src/components/groups` (KT-4) — the hooks for groups. They are made in
  Settings → Groups and offered by name in the share dialog and in a
  teamspace's settings.
- `src/components/settings/audit-section.tsx` and `security-section.tsx`
  (KT-5) — for owners and admins. What an audit entry says, its filters and
  the CSV are in `src/lib/audit.ts`; the words for what a workspace has turned
  off are in `src/lib/workspace-settings.ts`.
- `src/components/settings/sso-section.tsx` (KT-6) — email domains and single
  sign-on, inside Settings → Security. `/login` asks whether the email has an
  identity provider before it asks for a code; the words for a sign-in that
  failed are in `src/lib/auth-errors.ts`, those for a refused setting in
  `src/lib/sso.ts`.
- `src/components/editor` — BlockNote 0.57 (Mantine UI) bound to the page's
  Yjs document (`PAGE_DOC_FRAGMENT`), loaded with `next/dynamic` by the page
  route only. Its schema is BlockNote's default, the one pages-worker reads.
- `src/lib/doc-sync.ts` — the autosave loop: local updates are queued and
  saved through `POST …/doc` every second, the answer is applied with a remote
  origin, and an idle visible page pulls every 10 s. Live collaboration is a
  later milestone. `refresh()` pulls at once (after Enhance writes to the page).

## New note (KP-10)

- "New note" in the sidebar, Home's write field and cmd-K open the composer
  (`src/components/capture/capture-dialog.tsx`, the frame's `openCapture`):
  a box to type anything into and, under it, where the note goes. The page is
  always shown before the note is saved; Cmd/Ctrl+Enter saves.
  - **The suggested page**: the page whose title shares words with the note,
    with the words that matched. Titles only, of the hundred pages edited
    most recently; matching a note against what pages say is not built.
  - **A new page**, titled from the note's first line.
  - **Another page**, picked from the same hundred, filtered by title.
  "Pick the page for me" (this device, `localStorage`) chooses the suggestion
  when there is one; off, a new page is chosen and the suggestion only offered.
- `src/lib/capture.ts`, plain and tested in `tests/web-console-next`:
  `noteParts` (title and lines), `suggestPage`, `appendNoteToDoc` (after the
  last block, under the day's date once, before a trailing empty paragraph)
  and `appendNoteToPage`: online it loads the server's document, appends and
  saves only the difference; offline, or when the server cannot be reached,
  it writes into the device's copy and lists the page as unsent (KN-2). A
  page with no copy on the device cannot be added to offline, and the
  composer says so. `removeNoteFromPage` is the toast's Undo.
- A note saved as a new page is a `page.create` through the outbox with its
  text in the device copy (`usePageActions().create` with `lines`), sent by
  `sendUnsentPage` once the create has landed, or by the frame when online.
- Home no longer shows the day strip (KG-29), today's other meetings (KG-15)
  or "Yesterday, in short": the week and the meetings waiting for notes are
  on Meetings. `src/lib/day-strip.ts` and its tests remain.

## Meetings (KG-5)

- "New meeting" in the sidebar and in cmd-K makes a meeting and opens its
  page. Since KG-10 both go through the outbox, online or not: a
  `page.create` (client page id, the deterministic seed) then a
  `meeting.create` (client `mtg_` id, `pageId` of that page). A page is known
  to hold a meeting by `client.meetings.getByPage` (`GET …/meetings?pageId=`),
  with the meeting ops still waiting on the device laid over it
  (`overlayMeeting`); a meeting whose create has not landed is shown from its
  op and the server is not asked.
- `src/components/meetings` — the meeting bar under the title, the top bar's
  recording indicator, the transcript panel, the consent notice (once per
  workspace, remembered in `localStorage`), Enhance (asks before replacing
  edited notes; then pulls the document so the new section shows).
- `src/lib/meetings` — the recording, as plain modules tested in
  `tests/web-console-next`: `chunk-recorder.ts` (a new MediaRecorder every
  30 s on the same stream, so each chunk is a whole WebM file; a timeslice's
  fragments are not decodable alone), `upload-queue.ts` (in seq order, 2 in
  flight, 3 tries with back-off, then a manual retry), `meeting-flow.ts`
  (the phases, polling after Stop, Enhance's errors, formats). `capture.ts`
  is the browser part: the mic and, in Chrome and Edge, a shared tab's audio,
  mixed in an `AudioContext` at 16 kHz mono and encoded as Opus.
- A screen puts its breadcrumb and buttons in the top bar through
  `useFrame().topbar` (portals into the bar's two slots).

## The live transcript (KG-7)

- While this tab records, the transcript panel opens and shows the live
  segments as they arrive (newest at the bottom; it follows them unless the
  reader scrolled up) under a status: Live, Connecting…, Reconnecting…, or
  Offline — the transcript will be filled from the recording. The chunks
  (KG-5) go on beside it whatever the socket does; after Stop the stored
  transcript (`getTranscript`) replaces the live copies once the meeting is
  `ready`.
- `src/lib/meetings/pcm.ts` — Float32 to 16 kHz PCM16LE in 250 ms frames,
  resampled by linear interpolation; `PCM_WORKLET_SOURCE` is the same code as
  an AudioWorklet, loaded from a Blob URL by `capture.ts`'s `tapPcm` on the
  same mix the recorders use. The tests run both and compare the frames.
- `src/lib/meetings/live-socket.ts` — the socket: `wss://<api>/v1/
  organizations/{org}/meetings/{id}/live`, token as the `bearer.<token>`
  subprotocol beside `keeper.v1`; reconnects after 1, 2, 5, 5, 5 s, then
  offline; 10 s of frames kept while not live; `resume {offsetMs}` when audio
  was lost; `stop` on Stop; 4401/4403/4404/4002 end it.
- `src/lib/meetings/live-transcript.ts` — the page's `LiveTranscriptStore`
  (the recording writes it, the panel reads it with `useSyncExternalStore`),
  `mergeTranscript` (one per seq, stored first; empty text left out; by
  `startMs`), the status line, the follow-the-bottom rule.
- A page whose meeting is `recording` opens the panel once: the stored
  segments, and a viewer socket (`?role=viewer`) that shows another tab's or
  device's recording live (`components/meetings/use-live-transcript.ts`);
  while that socket is not live the panel asks for the transcript every 5 s.
  Resume, after a reload, makes this tab the writer again.

## Recording offline (KG-10)

- **Online, nothing changes**: chunks go straight up through the KG-5 upload
  queue (2 in flight) and Stop is a direct `POST …/stop`.
- **A chunk recorded offline** (`navigator.onLine` false, or its upload threw
  a network error, or the meeting's create has not landed) is kept in the
  audio store, `src/lib/meetings/audio-store.ts`: IndexedDB
  `keeper:<usr_id>:<org_id>:audio` (stores `chunks` — bytes as an
  ArrayBuffer — and `meta`), opened through `noteLocalDb` and never after the
  sign-out halt. An `audio.upload {meetingId, seq, durationMs, contentType}`
  op goes into the outbox with the Idempotency-Key the chunk was (or would
  have been) sent with. Once one chunk of a recording has gone that way, the
  rest of the recording does too, and Stop is a `meeting.stop` op after them
  (the server hears Stop after the last chunk). The bar says "N parts kept on
  this device"; the queue's status is `saved`.
- **Replay.** The outbox reads the bytes, uploads them, and deletes them from
  the device after a 2xx. A refused chunk is dropped with one toast: 404/403
  (access lost) takes the meeting's later ops and their bytes; 409 (the
  meeting no longer takes audio) the later chunks; anything else only itself.
  401 stops the outbox and drops nothing. Bytes no op will send (a delete
  that failed) are swept at the next start once 10 minutes old.
- **Bounded**: 500 MB or 6 hours of audio waits on a device. Recording
  offline will not start past it, and a chunk past it fails with one toast.
- **Enhance pressed offline** (or while the meeting's ops still wait) is a
  `meeting.enhance` op after Stop. 503 `llm_not_configured` and 502
  `enhance_failed` are refusals with one toast; a 409 that says the meeting is
  still `transcribing` waits 15 s (`notBefore`, up to an hour) without
  holding back other pages' ops. When it lands the page's document is pulled.
- **The live socket** is not tried while the device is offline (`no_network`:
  "No connection — still recording; the transcript will be filled from the
  recording"); the browser's `online` event tries again with a fresh count,
  and `resume` tells the server's clock what was missed. Not tried at all for
  a meeting whose create has not landed. A recording whose live socket gave
  up gets its transcript from the chunks after Stop (KG-6's gap-fill).
- **Sign-out** deletes the audio database with the rest (it is in the
  registry), and a recording running then can no longer write to it.

## Offline (keeper-offline KN-2 to KN-4)

- **Documents on the device.** `src/lib/local-doc.ts`: each opened page's
  `Y.Doc` is bound to `y-indexeddb`, database
  `keeper:<usr_id>:<org_id>:doc:<pg_id>`, which also keeps `acked` (the state
  vector the server is known to hold all of) and `schema` (the page's KB-1
  version). `openPageDoc` opens the device copy first, then the server's
  document, and hands doc-sync exactly what the server lacks
  (`encodeStateAsUpdate(doc, serverVector)`); with no server (no network, a
  5xx, or 4 s of silence) it opens the copy alone and sends what it holds
  beyond `acked` on reconnect. A page the device never held shows "Not
  available offline"; a `not_found`/`forbidden` answer never opens the copy.
  A page left with unsent changes is listed in `localStorage`
  (`<prefix>.unsent.<usr>.<org>`) and sent by the frame on `online`
  (`components/app/use-device-sync.ts`).
- **Records on the device.** `src/lib/offline-cache.ts`: TanStack's
  persisted cache (workspaces, profile, page records, tree, favourites,
  recents; 7 days) in `keeper:<usr_id>:query-cache`, restored only for the
  token it was seen with (`<prefix>.offline-account` holds the user id and an
  FNV tag of the token). Sign-out deletes every `keeper:<usr_id>:*` database
  (KN-4 below).
- **The indicator.** `src/lib/sync-status.ts` + `components/app/sync-indicator.tsx`:
  a cloud-off icon when the browser is offline or a save found no network, a
  spinner after 1.2 s of changes waiting, nothing otherwise. It replaced the
  page's "Saving… / Saved" text.
- **The service worker.** `public/sw.js` (plain JS, production builds only,
  scope `/`, registered by `src/lib/sw-register.ts`). It imports
  `/sw-manifest.js`, written into `.open-next/assets/` by
  `scripts/sw-manifest.mjs` at the end of `build`: the build id and the
  chunks to precache (root chunks, every offline route's chunks, the page
  editor: about 2.6 MB of the 13 MB). Other `/_next/static/**` files are
  cached first-use (content-hashed). App navigations (`/`, `/login`,
  `/welcome`, `/w/**`) are stale-while-revalidate from `keeper-pages-<build>`;
  with nothing cached for the address, the cached document of the same shape
  (a page for a page, a Home for a Home, including the `/w/_/home` and
  `/w/_/p/_` shells fetched at install), then `/offline.html`. It never
  touches another origin (the edge API), a request with `Authorization`, a
  non-GET or an RSC fetch. A new worker waits for the next load or for the
  update toast's Reload (below).
- **The outbox (KN-3).** `src/lib/outbox.ts`: every change to the page tree
  (create, rename/icon/cover, move, favourite and unfavourite, trash,
  restore) is an op stored in `keeper:<usr_id>:<org_id>` (store `outbox`,
  auto-increment `seq`) with an `Idempotency-Key` made at enqueue, and sent
  one at a time in order under the Web Lock `keeper:outbox:<usr>:<org>`, so
  two tabs never replay the same op at once. 2xx removes it; a network error
  or 5xx backs off 1, 2, 5, 15, 30 s; 429 waits `Retry-After`; 401 stops
  sending until signed in again; any other 4xx (404, 403, 409, 422) drops it
  and the later ops that depend on it (a sub-page of a page whose create was
  refused), rolls the change back and says so in one toast. Every tree
  action goes through it, online or not (`usePageActions` in
  `components/pages/use-pages.ts`), so an online rename can never overtake
  an offline create; only "Delete for good" is sent directly. The cache side
  is `src/lib/page-cache.ts` (`applyOptimistic`, re-laid over every refetch
  while the op waits; `settleApplied`; `undoRefused`), and the frame runs it
  (`components/app/use-outbox.ts`). A page is created with a client-made v4
  `pg_` id (KN-1) and its device copy is seeded with `seedUpdateForPage`, so
  it opens and takes text offline; its record, document load and saves wait
  for its create to land (`awaitPageCreated` in `src/lib/outbox-runtime.ts`),
  then the device copy merges with the server's identical seed as one root.
  The indicator counts the pages the outbox's ops touch. Database cell edits
  (`row.values`) wait for keeper-databases.
- **The offline set (KN-4).** `src/lib/offline-set.ts`: every page opened in
  the last 14 days (on this device, or anywhere as the server's recents say)
  and every favourite, capped at 200 pages or 50 MB (the encoded Yjs state of
  each device copy). Ranked: pages with unsent changes (never evicted), then
  favourites, then most recently opened; beyond the cap the least recently
  opened are deleted from the device. The frame runs it
  (`components/app/use-offline-set.ts`): 5 s after the app settles, then every
  10 minutes and on `online`, it fetches one document at a time in an idle
  callback, those missing or whose page's `updatedAt` moved, pausing offline,
  on `navigator.connection.saveData` and for `Retry-After` on a 429. What it
  keeps is in `keeper:<usr_id>:<org_id>:offline` (store `offline-set`,
  `src/lib/offline-store.ts`). Page records come from the recents and
  favourites lists, never `GET …/pages/{id}` (which counts as a visit), and
  are written stale so opening the page online still asks the server.
  Offline, the sidebar shows pages not on the device faint; opening one says
  "Not available offline". Quick find also searches favourites and every
  cached page record.
- **Unsynced changes (KN-4).** `src/lib/unsynced.ts`: a document save
  refused for good (403, 404, `page_in_trash`, `schema_too_new`,
  `doc_too_large`; not a network error, 5xx, 429 or 401), in the editor or by
  the frame's sender, keeps the device copy and lists the page (store
  `unsynced` of the same database); so does a page create the outbox saw
  refused if its copy holds text. Settings → My account → "Unsynced changes"
  lists them with Export as Markdown (BlockNote's `blocksToMarkdownLossy` in
  the browser, `components/editor/markdown-export.ts`, loaded on demand) and
  Discard (deletes the copy after a confirm); the top bar shows a cloud with a
  mark that opens them. A later acknowledged save of the page clears its entry.
- **Sign-out (KN-4).** `wipeLocalData` in `src/lib/offline-cache.ts` closes the
  tab's open device copies, deletes every `keeper:<usr_id>:*` database (from
  `src/lib/local-registry.ts`, the `localStorage` list
  `keeper:<usr_id>:databases` written before each database is opened, plus
  `indexedDB.databases()` where it exists: Firefox before 126 lacks it), the
  offline code's `localStorage` keys, and the service worker's
  `keeper-pages-*` caches (the static chunk cache holds no one's data and is
  kept). Nothing is written to the device after it starts.
- **Why ids come from the address.** A cached App Router document served for
  another URL hydrates cleanly, keeps the URL, and `usePathname()` is the real
  address, but `useParams()` and the server-passed `pageId` prop are the
  cached URL's. So the frame reads the workspace slug and the page screen the
  page id from the pathname (`workspaceSlugFromPath`, `pageIdFromPath`).
- **Trying it locally.** `pnpm -F @saas/web-console-next build`, then
  `pnpm exec wrangler dev --port 8788 --ip 127.0.0.1` in this directory and
  open `http://127.0.0.1:8788`. The in-app Browser pane cannot register
  service workers; use Chrome.

## Install (keeper-offline KN-5)

- **The manifest.** `/manifest.webmanifest` (`src/app/manifest.webmanifest/route.ts`,
  contents in `src/lib/web-manifest.ts`), built per request so `name` and
  `short_name` are the configured product (`CONSOLE_PRODUCT_NAME`, shown as
  "Memorize"). `id` and `scope` `/`, `start_url` `/?source=pwa`, standalone,
  PNG icons 192 and 512 (`any`) and 512 (`maskable`), shortcuts "New page"
  (`/?action=new-page`) and "Search" (`/?action=search`).
- **The icons.** `public/icons/` (`icon-192.png`, `icon-512.png`,
  `maskable-512.png`, `apple-touch-icon.png` 180), drawn from the mark by
  `pnpm -F @saas/web-console-next icons` (`scripts/icons.mjs`, sharp). They
  are committed: rerun the script when the mark changes. The service worker
  precaches them, the manifest and `/`.
- **iOS.** The layout's metadata: `apple-mobile-web-app-capable`, the status
  bar style, the title and the apple-touch-icon link; the theme colour per
  scheme.
- **Install app.** `src/lib/install.ts` keeps Chromium's
  `beforeinstallprompt`; the workspace menu shows "Install app" when it has
  one (the row calls `prompt()`), and in Safari on iPhone or iPad a sheet
  "Tap Share, then Add to Home Screen". Never inside the installed app.
- **Shortcuts.** `/?action=…` is carried by the root redirect into the last
  workspace; the frame (`components/app/launch-action.tsx`) creates a page
  through the outbox or opens quick find, then drops the parameter.
- **Updates.** When a deploy's worker is installed and waiting, a toast says
  "A new version of Memorize is ready" with Reload (`src/lib/sw-update.ts`,
  `components/app/update-prompt.tsx`): `SKIP_WAITING` to the waiting worker,
  one reload on `controllerchange`. The app also checks for a new worker
  when a tab becomes visible and hourly.

## Scripts

```bash
pnpm -F @saas/web-console-next dev          # next dev on :3001
pnpm -F @saas/web-console-next typecheck    # tsc --noEmit
pnpm -F @saas/web-console-next lint         # eslint
pnpm -F @saas/web-console-next build        # next build (standalone) + opennextjs-cloudflare build
```

`next dev` with no environment set offers both API targets and uses the first,
**stage**; `CONSOLE_DEPLOY_ENV=stage` (or `prod`) locks it to one. The edge's
CORS allows `http://localhost:<port>` and `http://127.0.0.1:<port>`. On an API
running with debug delivery, the sign-in code comes back in the response and
the code step shows it ("Dev code: …"), so sign-in needs no mailbox.

The `build` script runs Next's standalone build (configured via
`output: "standalone"` + `outputFileTracingRoot` in `next.config.mjs`) and
then invokes `opennextjs-cloudflare build --skipBuild
--skipWranglerConfigCheck`, which reads `.next/standalone/**` and emits
`.open-next/`: `assets/**` (static assets) and `worker.js` (the Worker
entrypoint, `wrangler.jsonc#main`). `open-next.config.ts` has no R2/KV cache:
the app is session-authenticated and caches nothing on the server.

## Live preview

`orun preview` runs the console the way a coding session on orun.work does,
for its **Preview** tab (`spec.preview` in `component.yaml`, named by
`preview:` in `intent.yaml`). It is the console alone: `next dev` on
127.0.0.1:3001, talking to the product's deployed **stage** API, with only
its own packages installed and a 1 GiB heap, so it fits beside the agent in
the session's box. No Worker runs locally. `/login` renders in full; every
other address is behind sign-in and sends the visitor there.

```sh
orun preview start     # waits for :3001
orun preview status
orun preview logs web-console-next
orun preview stop
```

## Identity and deployment

The product's name, API host and storage prefix are read per request from the
Worker's `vars` (`wrangler.jsonc`, `src/lib/app-config.ts`), so one build
serves any environment. `appName()` is the name on screen ("Keeper"), and the
root layout renders it as `<meta name="application-name">`: the deploy smoke
test in `component.yaml` greps the server-rendered `/` for that tag.

`component.yaml` builds through `scripts/console-artifact.mjs`, which uses the
pinned prebuilt artifact only while the sources still hash to
`console-artifact.pin.json`; any change here builds from source.
