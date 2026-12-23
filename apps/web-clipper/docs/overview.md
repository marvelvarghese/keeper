# web-clipper

The browser extension that saves the page someone is reading, or what they
selected in it, as a page in Memorize (keeper-automation KU-8). One code base,
Manifest V3, built with esbuild into `dist/chrome` and `dist/firefox`.

- **Popup** (`src/popup.ts`): workspace, "Save to" (recent pages, and search),
  title, Save page, Save selection, then Open.
- **Background worker** (`src/background.ts`): holds the session and is the only
  part that calls the API.
- **Capture** (`src/capture.ts`, `src/markdown.ts`): run in the tab when the
  popup opens; finds the article with `@mozilla/readability` and turns it into
  Markdown with `turndown`.
- **Connect script** (`src/connect.ts`): on the app's `/clipper/connect` page
  only.

- **Names from Google Meet** (`src/names.ts`, `src/meet.ts`,
  `src/meet-page.ts`, `src/names-bridge.ts`; keeper-transcripts KV-9): off
  until the member turns it on in the popup. While the app records a call in
  this browser, it is told who Meet shows speaking, and when.

Images stay links to where they came from. A page is saved with its address as a
bookmark first. A long article is cut to what one page takes, and says so.

To build and load it, see the [runbook](runbook.md).
