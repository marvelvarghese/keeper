# WIP: KU-8, what is left (delete this file before the pull request)

An independent reviewer read the diff at `c4d3abaa`. **None of the findings
below is fixed.** Each needs a test that fails before its fix. They found no way
for another site to get the token, and none past the edge's route gate.

1. **Medium, by reading.** The edge answers 401 when identity or D1 fails for a
   moment, and `background.ts` `api()` deletes the token on any 401. Fix: show
   Connect but keep the token; the test that expects it gone changes with it.
2. **Medium, run.** A link's `title` isn't escaped, so a site can put
   `<!-- synced syn_… -->` in it and make a synced block (`markdown.ts`). Fix:
   drop `title` from links and images in `absolute()`.
3. **Low to medium, run.** `[button: …]` split over two elements becomes a
   button block (with no actions), and an image's `alt` with newlines or `](`
   breaks out of the image, so its lines are read as Markdown of their own. Fix: collapse and escape `alt`; break
   `[button:` up in the finished Markdown, outside code.
4. **Medium, run.** Nested tables take exponential time (depth 12: 9.5 s),
   because the `table` rule makes the cells before it looks for a table inside.
   Fix: look first.
5. **Low to medium, run.** `<pre>` without `<code>` (GitHub's markup) loses its
   lines and indentation. Fix: a rule making any `<pre>` a fenced block of its
   text, with a fence longer than any in it.
6. **Low to medium, by reading.** A retry after the 30 s timeout or a 503 can
   save the page twice: the edge stores an answer only when it is done. Fix:
   send a client-chosen page `id`, one for each key and share.
7. **Low, by reading.** A stored 4xx is replayed on "Try again" (`popup.ts`
   keeps `key`). Fix: a new key after a definite 4xx.
8. **Low to medium, by reading.** Enter pressed before the search answers picks
   the old list's first item, the top level. Fix: clear the options on `input`.
9. **Low, by reading.** Rolling identity-worker or the edge back past KU-8 makes
   clipper tokens full sessions. Fix: a runbook line, to end labelled sessions
   first; a token prefix of its own would be sturdier.
10. **Cosmetic, run.** A cell with `\|` splits in two; backticks in a code
    class break its fence.

Not reviewed: how mcp-worker treats an `sps_ses_` token (`/mcp` skips
`resolveActor`, so check that a delegated one is refused); whether sign-in keeps
`next=/clipper/connect?nonce=…`; what a reader sees for a foreign synced id;
encoded paths at the gate; accessibility beyond the markup.

Then: decide on `tests/web-clipper/browser/`, run the suites again, merge main
(redeploy stamps: keep the later; migration 560 must still be free), open the PR.
