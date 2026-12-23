# web-clipper — runbook

Nothing deploys from here: CI builds and typechecks it. Until it is in the
stores, load it unpacked.

## Build

```bash
pnpm --filter @saas/web-clipper build
```

is for prod. For stage:

```bash
pnpm --filter @saas/web-clipper build:stage
```

`CLIPPER_APP_ORIGIN` and `CLIPPER_API_ORIGIN` point a build at an app and an API
of your own.

## Load

- **Chrome, Edge:** `chrome://extensions` → Developer mode → Load unpacked →
  `apps/web-clipper/dist/chrome`.
- **Firefox:** `about:debugging#/runtime/this-firefox` → Load Temporary Add-on →
  `apps/web-clipper/dist/firefox/manifest.json`. It is gone when Firefox closes.

Then click the extension, Connect, and Connect again on the page it opens.

## When something is wrong

- **"Open this from the clipper"** on the connect page: it wasn't opened by the
  extension's Connect, or the build is for another environment, or 30 minutes
  passed. Start again from the popup.
- **The popup shows Connect, or "didn't accept the connection"**: the session
  was ended in Settings or has run out (90 days, or that of the sign-in where
  the workspace requires single sign-on). Memorize says the same for a moment
  when it can't look sessions up, so open the popup once more before connecting.
- **"This page can't be saved"**: the browser's own pages, its extension store
  and its PDF viewer are closed to extensions.

- **No names from Google Meet** (Chrome and Edge only): names are on in the popup, the recording
  shares the Meet tab's sound, Meet is in this browser and profile, and one
  call is open. The transcript panel says when they stop. If a call shows
  tiles and none is read, Meet's page has changed: mend `src/meet-page.ts`.
  To stop taking names from everyone, set `MEETINGS_NAMES` to `off` in
  meetings-worker.

- **The notice wasn't posted in Google Meet:** the app's notice card says why. If
  it says the chat couldn't be opened in a call that has one, Meet's page has
  probably changed: compare the selectors in `src/post-notice.ts`.

## Try names in a real call (before `MEETINGS_NAMES` is `meet` on prod)

1. Load the stage build, Connect, and turn on Names from Google Meet.
2. Join a call with two other people. Record it on stage with "Share a tab's
   audio", choosing the Meet tab. Let each person speak a few sentences.
3. Stop. The others' lines should carry their Meet names, and yours Me.
4. Do it once with an earlier call's tab still open, once with the Meet tab
   out of sight, once with someone presenting,
   and once with the pointer moving over the tiles.

## Publish (owner)

Raise `version` in `package.json`, build for prod, zip the contents of each
`dist` folder, and upload them to the Chrome Web Store and Firefox Add-ons. The
Firefox id, `web-clipper@keeper`, can't change after the first upload.
