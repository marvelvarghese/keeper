# keeper-release (KR) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KR1 — prod sign-in and the leftovers | **Blocked on the owner** (KR-1, KR-2, KR-3); KR-10 done | #36 (KR-10) |
| KR2 — import, export and templates | KR-4 to KR-7, KR-15 and KR-22 merged and verified on stage; the prod Notion run waits on KR-1 | #142, #149, #151, #154, #241, #250 |
| KR3 — the open-source release | | |

## Tasks

| Task | State | Waiting on |
|---|---|---|
| KR-1 prod sign-in | **Blocked on the owner** | A sending domain verified in Cloudflare Email Service (`mail.<domain>`, with its SPF, DKIM and DMARC records, on Workers Paid), and/or a Google OAuth web client with the redirect URI `https://keeper-api-edge-prod.cookpool.workers.dev/v1/auth/oauth/google/callback`, its secret set by the owner with `orun secrets set GOOGLE_OAUTH_CLIENT_SECRET --org ws_P02N2KWX --env prod` (and `OAUTH_STATE_SECRET` if absent). No agent work can start before one of them exists. |
| KR-2 custom domain | **Blocked on the owner** | The domain's DNS zone in the Cloudflare account Keeper deploys into. Then one pull request by the "Setting the domain later" procedure. |
| KR-3 notepool deletion | **Blocked on the owner** | The owner's go-ahead and the deletions themselves (repository, workspace `ws_E6DGPGYZ`, the notepool Workers, D1 `notepool-stage` and `notepool-prod`). An agent may list them read-only first. |
| KR-10 Memorize name, landing, sign-up | Done | #36 |
| KR-11 sign-in history kept 12 months | Merged (#221); live | A daily run on identity-worker at 03:43 UTC (`src/sign-in-history.ts`). **The first runs are not confirmed**: nobody has looked at them in Cloudflare, nor tried back-dated rows on stage. Before 2027-12-09 nothing is old enough, so every real run should count 0. Migration `760_identity_sign_in_history` (indexes only) |
| KR-12 every suite runs on every pull request | Done (#222) | `.github/workflows/tests.yml`, on every pull request and on `main`, as the check "every test suite" |
| KR-13 sign-in codes | Merged (#227); verified on stage | Verified on stage 2026-12-23 with throwaway accounts: a normal sign-in, the right code after one wrong try, a used-up code refused, a code tried 10 min 30 s after it was sent refused, and a new code for that address. The limits on wrong tries are checked by the tests, not on stage. Migration `780_identity_login_attempts` (one column, one index) |
| KR-14 longer codes, and a limit on codes sent | Done (#262, #265); verified on stage | First step, on stage 2026-12-23 with throwaway accounts: a normal sign-in with six digits; a code of eight refused with its own sentence while six are sent, and the right one then worked; the sixth request for one address from one network refused with when to ask again, while another address still got a code. Second step (`SIGN_IN_CODE_LENGTH` is `"8"`), on stage 2026-12-24: a sign-in with eight digits, and six digits refused with the sentence for old copies of the app, after which the right code still worked. **Both must be live before sign-in opens on prod (KR-1).** Migration `790_identity_code_sends` (two columns, one index) |
| KR-24 an address's codes pause after 50 wrong tries in an hour, or 120 in a day | Merged (#273); verified on stage | Verified on stage 2026-12-24: after 21 wrong tries in the hour the right code still signs in. No migration |
| KR-25 pages shared with a member's email close to them when they are removed | Merged (#274); verified on stage | Verified on stage 2026-12-24 with throwaway accounts: the page closes and leaves Shared with me, another workspace's share and a public page stay, the audit log says one page, and the page shared anew opens. Leaving and SCIM are checked by the tests, not on stage. No migration |
| KR-26 `main`'s deploys go one at a time, in order | Merged (#275); seen on `main` | Seen on `main` 2026-12-24 with two merges 29 seconds apart (#279, #278): the second run waited three minutes, started 7 seconds after the first ended, and none was cancelled. Before the merge a trial workflow showed that a failed run does not hold back the next |
| KR-27 a removal ends the invitations waiting for the member's email | Merged (#276); verified on stage | Verified on stage 2026-12-24 with throwaway accounts: a waiting invitation ends with the removal, somebody else's stays, and one made afterwards works. Leaving and SCIM are checked by the tests, not on stage. No migration |
| KR-28 small faults | Merged (#277); verified on stage | On stage 2026-12-24, in Chromium with the processor slowed six times: React's error 418 in none of 36 loads (35 before), and the inbox count is the list's when a page is closed to the member and when it is opened again. pages-worker lints clean. Sharing a page by email, said to take about 4 s, took 0.7 s for the API and 1.4 to 1.9 s in the app until the person is listed, so nothing was changed. No migration |
| KR-29 the lists of meetings and teamspaces are in the public API's document | Merged (#279); verified on stage | Verified on stage 2026-12-24: `GET /v1/openapi.json` has both. No route changes, no migration |
| KR-16 who creates a workspace, who removes an owner | Merged (#240); verified on stage | Verified on stage 2026-12-23: a person creates a workspace, an API key gets 403, an admin removes a member but not an owner, an owner removes an owner, and the last owner stays. No migration |
| KR-17 diagrams load nothing from other sites | Merged (#242); verified on stage | Verified on stage 2026-12-23, in Chromium at desktop and phone size, light and dark: 20 kinds of diagram and the flowchart builder draw, and the browser sends nothing to another site. **Not checked: Safari, Firefox, and the desktop and phone apps**. No migration |
| KR-18 an Idempotency-Key belongs to its caller | Merged (#244); verified on stage | Verified on stage 2026-12-23: a repeat gets the first answer, another person with the same key gets their own, signed out is 401. The store's key format is new (v2). No migration |
| KR-19 search's cursor is sealed | Merged (#245); verified on stage | Verified on stage 2026-12-23: a search with 26 results read to its end in two pages; a changed cursor answers 422. No migration |
| KR-20 the projects routes agree with teamspaces | Merged (#246); verified on stage | Verified on stage 2026-12-23: the projects list of an owner, a builder and a viewer beside a private, a closed and an open teamspace; a member sees the private one once in it; a teamspace archived by its own route. No migration |
| KR-21 limits per client address | Merged (#247); verified on stage | Verified on stage 2026-12-23: `/health` answers, with its limit in the headers. The limits themselves are checked by the tests, not on stage. No migration |
| KR-4 import jobs, Markdown folder | Done (#142) | Verified on stage 2026-12-22: a zip of 20 Markdown files in three folders with front matter, links and an image imported through Settings → Import with its tree (23 items, no problems), page links, backlinks and the image |
| KR-5 Notion import, Settings → Import | Merged (#149); verified on stage | Stage 2026-12-22: the committed Notion fixture (wiki, sub-page with image, a database of 4 rows) imported with its tree and a table typed select, number, date (with a range), checkbox, multi_select, text. **The prod run of a 50-page export waits on KR-1** (nobody can sign in on prod) |
| KR-6 export | Merged (#151); verified on stage | Stage 2026-12-22: the page menu's Export of a page with its sub-pages as Markdown answered a zip (200, 3.7 s) and downloaded |
| KR-7 templates | Merged (#154); verified on stage, **slow** | Stage 2026-12-22: "Use as template" on the imported Team Wiki, then New page → Team Wiki made a copy with its sub-page and its database (4 rows, every value), links pointing at the copies. **The use took 13.9 s for 7 pages (~2 s a page)**: a 200-page template would not finish in one request. Follow-up: run a use as a job (like imports) and show progress, or lower the cap |
| KR-15 a copy keeps the privacy of the page it was made from | Merged (#241); verified on stage | Verified on stage 2026-12-23: a copy of a restricted template, with its sub-page, opens for the person who made it, and for others once shared; a copy from a private teamspace is its maker's; an open template makes an open copy. No migration |
| KR-22 a copy brings along the files that are for the same people | Merged (#250); verified on stage | Verified on stage 2026-12-23: a template's own file and one kept on an open page come along; one kept on a restricted page stays with that page. No migration |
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
- **KR-7: the chevron is on All pages' "New page", not on Home.** Home has
  no "New page" button since KP-10 (its first thing is the write field,
  which opens the composer); the sidebar's + and All pages' "New page" have
  the chevron. It shows only when the workspace has a template the member
  can open.
- **KR-7: only a marked page can be used.** `POST …/templates/{id}/use` on a
  page that is not marked answers 404, as for a page the caller cannot see.
  A database row cannot be marked (422).
- **KR-7: what the copy leaves out.** Sub-pages the caller cannot read, with
  everything under them; trashed sub-pages; the reverse side of a relation
  whose forward side is outside the template; links of a relation to a
  database outside the template (the property is copied one-way, empty);
  rollup and formula properties (keeper-databases-plus KA-3 landed them after this was built; copying them is a follow-up); files of pages
  the caller cannot read, or of pages for other people than the copy (KR-22;
  the reference stays). Comments, versions, grants and favourites are not
  copied; for restrictions see the copy's access, below. Copied blocks get new
  ids.
- **KR-7: a use is online only and not an outbox op.** It copies on the
  server; the app sends it with a random idempotency key and opens the copy
  when it lands. Marking also goes straight to the server.
- **KR-7: events.** Besides `template.used`, marking and unmarking append
  `template.marked` and `template.unmarked` (only when something changed).
- **KR-7: a copy takes its new parent's access**, and keeps the privacy of
  the page it was made from (KR-15): where the copy would go to other
  people than the template is for, it is restricted to the person who made it.
  A template's grants are not copied. Use needs view on the template and edit
  where the copy goes.
- **KR-7: limits per use.** At most 200 pages, 100 files and 500 MB of
  files (413 `template_too_large`, nothing kept). A 200-page use is not yet
  measured against the Worker's per-request limits on stage; moving the copy
  into a job like imports is the fallback if it is too slow.
- **KR-11: a record can outlive the 12 months by up to a day**, until the next
  daily run, or by a few days if more than 20,000 of a table fall due at once.
  `GET /v1/auth/security-events` shows it until then: the list is not filtered.
