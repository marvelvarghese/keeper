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
| `/login` | Sign in: an email, then the six-digit code sent to it; a button per configured OAuth provider |
| `/auth/callback` | Where an OAuth sign-in returns (the token arrives in the URL fragment) |
| `/welcome` | First run, shown once after a person's first sign-in: name the workspace, or skip |
| `/invite/[token]` | Where an invitation's link opens: sign in if needed, then "Join <workspace>" |
| `/create-workspace` | A name and Continue: for an account with no workspace, and from the switcher |
| `/w/[workspace]/home` | Home, inside the frame: recent pages, favorites, New page |
| `/w/[workspace]/p/[pageId]` | A page: icon, title and the BlockNote editor; read-only while in the trash. A page that holds a meeting also shows the meeting bar (Record, Stop, Transcript, Enhance) and the transcript panel |
| `/w/[workspace]/…?settings=account\|workspace\|members` | Settings, a dialog over any screen |

The frame (`src/components/app/app-frame.tsx`) is the sidebar (workspace
switcher, Search, Home, New meeting, Favorites, the page tree, Trash, Settings, Invite
members; collapsible, a drawer under 768px), the top bar, quick find (cmd-K)
and Settings (cmd-,).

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
- `src/components/editor` — BlockNote 0.57 (Mantine UI) bound to the page's
  Yjs document (`PAGE_DOC_FRAGMENT`), loaded with `next/dynamic` by the page
  route only. Its schema is BlockNote's default, the one pages-worker reads.
- `src/lib/doc-sync.ts` — the autosave loop: local updates are queued and
  saved through `POST …/doc` every second, the answer is applied with a remote
  origin, and an idle visible page pulls every 10 s. Live collaboration is a
  later milestone. `refresh()` pulls at once (after Enhance writes to the page).

## Meetings (KG-5)

- "New meeting" in the sidebar and in cmd-K makes a meeting (and its page,
  `client.meetings.create`) and opens the page. A page is known to hold a
  meeting by `client.meetings.getByPage` (`GET …/meetings?pageId=`).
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
