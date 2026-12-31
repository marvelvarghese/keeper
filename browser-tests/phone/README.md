# The app in real browsers, at a phone's size

Playwright opens the built app (`apps/web-console-next`) in Chromium as an
Android phone, in WebKit as an iPhone and in Chromium at a desktop's width,
against a made-up API in the browser (`src/fake-api.ts`): no account, no
network. `.github/workflows/phone.yml` runs it on a pull request that touches
the app and keeps the pictures it takes.

Outside the pnpm workspace on purpose, with its own lockfile: Next lists
`@playwright/test` as an optional peer, so inside it the app's own lock would
change with every version of this.

By hand, after `pnpm --filter @saas/web-console-next exec next build`:

```bash
cd browser-tests/phone && npm ci && npx playwright install chromium webkit && npm test
```
