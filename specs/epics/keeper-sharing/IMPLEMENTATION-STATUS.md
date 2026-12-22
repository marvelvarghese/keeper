# keeper-sharing (KS) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KS1 — full-text search and backlinks | KS-1 (the index) in review | |
| KS2 — one access function | | |
| KS3 — share, restrict and guests | | |
| KS4 — publish to web | | |

## KS-1 — as built

- Migration `370_pages_search`: `kp_search_docs` (rid, page, org,
  `links_seq`), the FTS5 table `kp_search_fts (org, title, body)` with
  `unicode61 remove_diacritics 2`, and `kp_links` indexed by target. It
  backfills every page's title and block text, in block order, and runs
  again without doubling a row (tested).
- `saveDoc` writes the page's search row (rewritten from the `kp_blocks` rows
  the batch just wrote) and its links in the same batch as the projection,
  and sets `links_seq` to the document's seq. A rename rewrites the row in
  its batch; a purge deletes the rows and every link from or to the subtree.
- `projectBlocks` reports links by URL (`linkedPages`, from `/p/pg_…` in an
  inline link's href) beside `pageLinks`; an inline database block links to
  its database. `GET …/doc` rebuilds the links after it answers when
  `links_seq` is behind the document.
- An independent review found a new page had no search row until its first
  save, and that the background rebuild could mark links from an older
  document current over a newer merge's. Now `createPage` writes the row in
  its batch, and the rebuild names the seq it read and aborts, writing
  nothing, when the document moved on (both tested).
- The runbook (`apps/pages-worker/docs/runbook.md`) records that `d1
  export` may refuse the virtual table, and how to rebuild the index.

## Departures from the design

- **KS-1: migration 370**, the next free number in tens.
- **KS-1: an inline database block counts as a link** to its database page,
  so the database lists the page that shows it among its backlinks.
