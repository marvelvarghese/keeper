# keeper-release (KR) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KR1 — prod sign-in and the leftovers | **Blocked on the owner** (KR-1, KR-2, KR-3); KR-10 done | #36 (KR-10) |
| KR2 — import, export and templates | KR-4, KR-5 merged; KR-6, KR-7 in review | #142, #149 |
| KR3 — the open-source release | | |

## Tasks

| Task | State | Waiting on |
|---|---|---|
| KR-1 prod sign-in | **Blocked on the owner** | A sending domain verified in Cloudflare Email Service (`mail.<domain>`, with its SPF, DKIM and DMARC records, on Workers Paid), and/or a Google OAuth web client with the redirect URI `https://keeper-api-edge-prod.cookpool.workers.dev/v1/auth/oauth/google/callback`, its secret set by the owner with `orun secrets set GOOGLE_OAUTH_CLIENT_SECRET --org ws_P02N2KWX --env prod` (and `OAUTH_STATE_SECRET` if absent). No agent work can start before one of them exists. |
| KR-2 custom domain | **Blocked on the owner** | The domain's DNS zone in the Cloudflare account Keeper deploys into. Then one pull request by the "Setting the domain later" procedure. |
| KR-3 notepool deletion | **Blocked on the owner** | The owner's go-ahead and the deletions themselves (repository, workspace `ws_E6DGPGYZ`, the notepool Workers, D1 `notepool-stage` and `notepool-prod`). An agent may list them read-only first. |
| KR-10 Memorize name, landing, sign-up | Done | #36 |
| KR-4 import jobs, Markdown folder | Merged (#142); deployed to stage and prod | The stage run of 20 Markdown files is done through Settings → Import |
| KR-5 Notion import, Settings → Import | Merged (#149) | The prod run of a 50-page export needs a signed-in prod account, so it waits on KR-1 |
| KR-6 export | In review | |
| KR-7 templates | Not started | |
| KR-8 licence and guides | Not started | The owner's yes to publishing baseline-derived code under AGPL-3.0 (KR-A) before it can merge as done |
| KR-9 scan, name, public | Not started | The owner: the name (KR-B), approval of identity data, KS-6, and making the repository public |

## Departures from the design

- **KR-4: the zip cap is 100 MB, not 500 MB.** Cloudflare refuses request
  bodies over 100 MB on the plan Keeper runs on, so a larger zip cannot
  arrive in one upload. A larger Notion export arrives as several zips
  (Notion splits its exports into parts anyway).
- **KR-4: the zip is not a `kp_files` row.** A file belongs to a page, and an
  import's zip belongs to no page; it is stored at `imports/<org>/<job>.zip`
  in the files bucket and deleted when the job ends. `POST …/imports` takes
  the zip as its body, as a file upload does, instead of a file id.
- **KR-4: items have a `folder` kind and the job has a `phase`.** A folder
  with no file of its own is a page without content; the phase (plan,
  create, images, fill, finish) is where a running job is.
- **KR-4: imports are a person's.** A member sees only the jobs they started;
  agents and service principals cannot start or read one (404). At most
  three may be queued or running in a workspace, two per member (429
  `too_many_imports`); a job idle for an hour holds no slot and the daily
  cron fails it.
- **KR-4: tighter entry limits than the design.** Markdown and CSV entries
  are at most 1 MB (a page is at most 1 MB) and are parsed in ~16 KB pieces;
  images at most 20 MB. The independent review showed the Markdown parser's
  tree costing ~1000× hostile input, enough to kill a Durable Object.
- **KR-5: databases from CSV get no Status property.** A Notion database
  arrives with its own columns; the default Status property and its options
  that a new database gets would be a column Notion never had.
- **KR-5: a row's content is matched to its CSV row by title.** Notion's CSV
  carries no page id; rows of the same title take the row pages of that
  title in name order. Row pages the CSV does not list become rows with no
  values.
- **KR-6: `blocksToHtml` is written here, in `packages/blocks/src/html.ts`.**
  The design takes it from keeper-sharing KS-9, which has not started; it is
  written to KS-9's done-when (escaping, http/https/mailto only, page links
  rewritten by the caller) so the public pages can use it.
- **KR-6: imports keep attachments.** For a subtree exported to Markdown to
  import back as the same blocks, imports now keep PDFs, video, audio, text
  and Office files as files (`FILE_MIMES`), and a paragraph that is only a
  link to one becomes its file, video or audio block. Import items gained a
  `file` kind.
- **KR-6: a database's own document is not exported** in a subtree (it is a
  table: `Title.csv` and its rows), and a single page exported alone keeps
  `keeper://` file links, since its files are not in the download.
