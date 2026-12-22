# WIP: the clipper in a real browser

Unfinished: scripts used by hand for KU-8, not tidied, not linted, not run by CI.
Decide in KU-8 whether to keep them or delete this folder before the pull request.

They drive the unpacked **stage** build against the real app page (a local
`next dev`) and a made-up API. Nothing reaches the network.

1. In an empty scratch directory, make a throwaway certificate as `k.pem` and
   `c.pem` (`openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem
   -days 2 -subj /CN=test`). Never commit it. For Firefox also
   `mkdir -p "ffhome/Library/Application Support" ffhome/Library/Caches`.
2. `pnpm --filter @saas/web-clipper build:stage`
3. In `apps/web-console-next`: `CONSOLE_DEPLOY_ENV=stage npx next dev -p 3111`
4. From the scratch directory: `node <here>/server.mjs`, then
   `node <here>/chromium.mjs <absolute path to dist/chrome> [dark]` or
   `node <here>/firefox.mjs <absolute path to dist/firefox>`.

The browser paths are Playwright's macOS builds (chromium-1255, firefox-1572):
change them elsewhere. Firefox's `page:` line prints `{ value: null }`; that is
the script, not the clipper.
