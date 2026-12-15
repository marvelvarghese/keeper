# apps/desktop — Memorize for macOS, Windows and Linux

keeper-offline KN-6 (design §8). A [Tauri 2](https://v2.tauri.app) shell:
one window that loads the hosted app, plus deep links and a quick-note
shortcut. The app itself is `apps/web-console-next`, unchanged: its service
worker and IndexedDB work in the system WebView, so the desktop app works
offline exactly as the web app does. There is no bundled copy of the app.

```
apps/desktop/
  link-cases.json        keeper:// links → app addresses; both parsers are tested on it
  frontend/index.html    a placeholder Tauri embeds (never shown)
  scripts/make-icons.py  draws src-tauri/icons/ from the app's mark (stdlib only)
  src-tauri/
    Cargo.toml           the app, and the root of a Cargo workspace (KG-11 adds crates/keeper-audio)
    build.rs             checks KEEPER_APP_URL
    tauri.conf.json      name, identifier, bundle, the keeper scheme
    src/lib.rs           windows, deep links, the shortcut, the plugins
    src/links.rs         the keeper:// parser
    icons/
```

**Not an Orun component, not a pnpm package.** There is no `component.yaml`
(the orun pipeline builds Workers and the console, not Rust) and no
`package.json` (pnpm's `apps/*` glob skips a directory without one, so the
lockfile, `turbo run build|typecheck|lint|test` and every orun lane are
untouched). It is built only by `.github/workflows/desktop.yml`.

## What it does

- **The window** loads `https://keeper-web-console-next-prod.cookpool.workers.dev`
  (a build for another environment: below). It remembers its size and place
  (`tauri-plugin-window-state`); the title bar is the system's. The page's
  origin is the hosted app's, so the edge's CORS list does not change.
- **Deep links.** `keeper://w/<workspace>/p/<pg_…>` opens that page in the
  window, `keeper://w/<workspace>/home` the workspace's Home. Anything else is
  ignored: the slug must be a workspace slug (`[a-z0-9-]`, ≤ 63), the page
  id `pg_` and 32 lowercase hex, and nothing else may follow (no query,
  fragment, user, port or other host). A link that starts a second copy of
  the app is handed to the running one (`tauri-plugin-single-instance`), which
  navigates and comes to the front. Inside the app, a page's ⋯ menu and the
  sidebar's page menu offer **Copy desktop link** under Copy link (which
  keeps the https address); in a browser only Copy link shows.
- **Quick note.** Cmd+Shift+K (macOS) or Ctrl+Shift+K (Windows, Linux),
  anywhere, while the app runs, opens a small always-on-top window on the
  app's `/quick-note`: a title, a text box, Save (Cmd/Ctrl+Enter), Escape to
  dismiss. The note becomes a page at the top of the workspace last opened on
  this device, through the outbox like any page (client id, deterministic
  seed, the text written into the device copy), so it works offline and is
  sent when the network is back. Saving navigates to `/quick-note/done`,
  which the shell intercepts and answers by closing the window. If another
  app holds the shortcut, the app still runs without it. `/quick-note` also
  works in a browser, where Save opens the new page.

**Security.** The pages are remote, so they get nothing native: no
capability is granted to any window (`app.security.capabilities` is empty),
no command is registered and `withGlobalTauri` is off. A script on the page
cannot reach the file system, a shell or a plugin. The app detects the shell
by `window.__TAURI_INTERNALS__` (Tauri's own) or `window.__KEEPER_DESKTOP__`
(an initialization script of ours); see `src/lib/desktop.ts` in the app.

## Build and run

Needs Rust (stable, `rustup`), Node and the Tauri CLI, and on Linux
WebKitGTK: `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
libxdo-dev`. See <https://v2.tauri.app/start/prerequisites/>.

```sh
cd apps/desktop
npm install --global @tauri-apps/cli@2.13.1   # or: cargo install tauri-cli --version "^2"
tauri dev                                      # opens prod
KEEPER_APP_URL=https://keeper-web-console-next-stage.cookpool.workers.dev tauri dev   # stage
tauri build --debug                            # a bundle for this machine
(cd src-tauri && cargo test)                   # the link parser against link-cases.json, and the shell's checks
```

`KEEPER_APP_URL` is read at build time (an `https://` origin, or
`http://localhost:<port>` for a local `next dev`); unset or empty means prod.
Remember that only stage can be signed in to today (STATE §2). Deep links in
`tauri dev`: on macOS the scheme is registered only by an installed bundle
(`tauri build`, then open the `.app`); on Linux and Windows the app registers
it at start.

## Release builds (CI)

Push a tag `desktop-v<version>` (keep `version` in `tauri.conf.json` and
`Cargo.toml` in step). `.github/workflows/desktop.yml` builds macOS (arm64 and
x64), Windows (x64; NSIS and MSI) and Linux (x64; AppImage, .deb, .rpm) and
uploads them as workflow artefacts (`memorize-<platform>-<arch>-<bundle>`) and
to a **draft** pre-release named after the tag; nothing is published until
somebody publishes the draft. "Run workflow" on the Actions tab builds the
same without a release; its `app_url` input makes a stage build.

The builds are **unsigned**: on macOS, right-click the app and choose Open
the first time (or `xattr -dr com.apple.quarantine Memorize.app`); Windows
SmartScreen warns ("More info" → "Run anyway").

`Cargo.lock` is not committed yet: KN-6 was written on a machine without
Rust. The first `cargo` run makes it; commit it with the next change here.

## What KN-7 adds (owner-gated, risk KN-G)

Signing and notarising, once the owner has bought the certificates: an Apple
Developer ID (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
`APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`), a
Windows code-signing certificate, and the auto-updater
(`tauri-plugin-updater` from GitHub Releases, signed with
`TAURI_SIGNING_PRIVATE_KEY`). The workflow names them, commented out; none is
created or used by KN-6.

The bundle identifier `ai.sourceplane.memorize` is what signing and the
WebView's data directory hang on: settle it before KN-7. Changing it later
moves the app's local data (signed-in session, offline pages).

## Not here

- Native notifications for inbox entries (design §8) wait for keeper-collab's
  inbox, which does not exist yet.
- Links to other sites open inside the window (Tauri has no per-link
  "open in the browser" without IPC to the page); the app's own pages are
  the only thing the window is meant for.
- Native audio capture (`crates/keeper-audio`, keeper-meetings KG-11) and the
  mobile targets (KG-13) will live in this Cargo workspace.
