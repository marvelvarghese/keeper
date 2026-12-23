# web-clipper-tests — architecture

`src/markdown.test.ts` runs the capture code on jsdom documents. `src/background.test.ts`
loads the background worker once with a made-up `chrome` and `fetch`, and sends it
messages as the popup, the connect page and strangers would. The popup itself is
not covered here; it was checked in Chromium by hand (see the epic's status file).
