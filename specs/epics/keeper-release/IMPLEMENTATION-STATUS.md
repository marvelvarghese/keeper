# keeper-release (KR) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KR1 — prod sign-in and the leftovers | **Blocked on the owner** (KR-1, KR-2, KR-3); KR-10 done | #36 (KR-10) |
| KR2 — import, export and templates | In progress: KR-4 | |
| KR3 — the open-source release | Blocked on the owner (KR-8 draft prepared, KR-9) | |

## Tasks

| Task | State | Waiting on |
|---|---|---|
| KR-1 prod sign-in | **Blocked on the owner** | A sending domain verified in Cloudflare Email Service (`mail.<domain>`, with its SPF, DKIM and DMARC records, on Workers Paid), and/or a Google OAuth web client with the redirect URI `https://keeper-api-edge-prod.cookpool.workers.dev/v1/auth/oauth/google/callback`, its secret set by the owner with `orun secrets set GOOGLE_OAUTH_CLIENT_SECRET --org ws_P02N2KWX --env prod` (and `OAUTH_STATE_SECRET` if absent). No agent work can start before one of them exists. |
| KR-2 custom domain | **Blocked on the owner** | The domain's DNS zone in the Cloudflare account Keeper deploys into. Then one pull request by the "Setting the domain later" procedure. |
| KR-3 notepool deletion | **Blocked on the owner** | The owner's go-ahead and the deletions themselves (repository, workspace `ws_E6DGPGYZ`, the notepool Workers, D1 `notepool-stage` and `notepool-prod`). An agent may list them read-only first. |
| KR-10 Memorize name, landing, sign-up | Done | #36 |
| KR-4 import jobs, Markdown folder | In review | |
| KR-5 Notion import, Settings → Import | Not started | |
| KR-6 export | Not started | |
| KR-7 templates | Not started | |
| KR-8 licence and guides | Draft PR: CONTRIBUTING.md, docs/self-host.md, README section; **no LICENSE yet** | The owner: (1) sourceplane's yes to publishing baseline-derived code under AGPL-3.0 (KR-A), linked from the PR; (2) adding the canonical text with `curl -fsSL https://www.gnu.org/licenses/agpl-3.0.txt -o LICENSE`; (3) a private security address for CONTRIBUTING.md; (4) a run-through of docs/self-host.md by someone with a clean account |
| KR-9 scan, name, public | **Blocked on the owner** (and on KR-8, KS-6) | The public name (KR-B), approval of the identity data the scan lists, keeper-sharing KS-6 passing, and the owner making the repository public. No agent step publishes anything |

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
