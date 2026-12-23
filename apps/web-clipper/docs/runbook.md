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

- **The notice wasn't posted in Google Meet:** the app's notice card says why. If
  it says the chat couldn't be opened in a call that has one, Meet's page has
  probably changed: compare the selectors in `src/meet.ts`.

## Publish (owner)

Raise `version` in `package.json`, build for prod, zip the contents of each
`dist` folder, and upload them to the Chrome Web Store and Firefox Add-ons. The
Firefox id, `web-clipper@keeper`, can't change after the first upload.
