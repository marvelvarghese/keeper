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
| `/w/[workspace]/home` | Home, inside the frame |
| `/w/[workspace]/…?settings=account\|workspace\|members` | Settings, a dialog over any screen |

The frame (`src/components/app/app-frame.tsx`) is the sidebar (workspace
switcher, Search, Home, Settings, Invite members; collapsible, a drawer under
768px), the top bar, quick find (cmd-K) and Settings (cmd-,).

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

## Where pages will mount

Pages, the page tree and the editor are not here yet. Their places are:

- the sidebar's `pages` prop (`src/components/app/sidebar.tsx`), between
  Search/Home and Settings: Favorites and the page tree;
- `HomeView`'s `actions` and `children` (`src/components/home/home-view.tsx`):
  "New page", then "Recently visited" and "Favorites";
- `useSearchResults` (`src/components/app/search-source.ts`): what quick find
  shows;
- the top bar's `title` and `actions` (`src/components/app/topbar.tsx`): the
  breadcrumb and a page's buttons;
- `useFrame()` (`src/components/app/frame-context.tsx`): the workspace (its
  `id` is what the API takes), the person, and `openSettings` / `openSearch`.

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
