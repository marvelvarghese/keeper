# keeper-release — implementation plan

Milestones land in order, except that KR1 waits on the owner and KR2 does
not have to wait for KR1. Each task is one pull request on an
`orun/KR-<n>-<slug>` branch with the `Orun-Task: KR-<n>` trailer, following
`docs/keeper/STATE.md` §5. Tasks marked **owner** cannot be finished by an
agent: the agent prepares everything, asks for exactly what is listed, and
the task is done when the owner has acted and the result is observable.

## KR1 — prod sign-in and the leftovers

**Owner provides, before KR-1 and KR-2 can finish:**
- a domain whose DNS zone is in the Cloudflare account Keeper deploys into
  (the `Marvelvarghese18` connection), and the Workers Paid plan Email Service
  needs (it costs money: the owner's call);
- `mail.<domain>` verified as a sending domain in Cloudflare Email Service,
  with the SPF, DKIM and DMARC records Cloudflare lists added to the zone;
- and/or a Google OAuth web client (client id, plus the secret set by the
  owner with `orun secrets set GOOGLE_OAUTH_CLIENT_SECRET --org ws_P02N2KWX
  --env prod`) with the redirect URI
  `https://keeper-api-edge-prod.cookpool.workers.dev/v1/auth/oauth/google/callback`,
  or a statement that the client id already in the template is theirs, with
  that URI added;
- the go-ahead to delete the notepool leftovers, and the deletions
  themselves (KR-3).

**Done when**
- a new person, using a real address, receives the six-digit code on prod and signs in, or signs in with Google on prod
- an invitation email sent on prod arrives
- `https://prod.<domain>` and `https://stage.<domain>` serve the console, and sign-in works from both
- `ai/context/deployment.md` lists the custom-domain URLs, written by the docs phase
- `github.com/marvelvarghese/notepool`, the notepool Workers' workers.dev URLs and the notepool workspace answer 404, and its D1 databases are gone
- sign-in history older than 12 months is deleted every day, and the privacy page can say so

Tasks:
- KR-1 (owner): prod sign-in by email from a verified sending domain, and/or Google OAuth
- KR-2 (owner): the custom domain for the console, by the "Setting the domain later" procedure
- KR-3 (owner): the owner deletes the leftover notepool build
- KR-11: sign-in history older than 12 months is deleted (design §12); no owner step, and it does not wait for KR-1

## KR2 — import, export and templates

Import jobs first with the simpler source (a folder of Markdown), so the job
machinery, the Durable Object and R2 range reads are proven on small input;
then Notion's export with CSV databases and the Settings → Import screen;
then export, which reuses the same `packages/blocks` conversions in the other
direction and gives the round-trip test; then templates.

**Done when**
- a folder of 20 Markdown files in three folders with images imports with its tree and images
- a Notion export zip of 50 pages with nested pages, images and one database imports on prod with its tree, content and table intact
- an import survives a deploy mid-way and finishes; a bad file becomes an error line, not a failed job
- a page exported to Markdown and re-imported has the same blocks, for every KP1 block type (test)
- a subtree exports as a zip that Notion-style folders mirror, with images
- New from template copies a template with its sub-pages and a database, and the copies' internal links point at the copies
- MCP `export_page` and `create_from_template` work and are pinned in the manifest test

Tasks:
- KR-4: import jobs: tables, the `ImportJob` Durable Object, range-read zips from R2, and Markdown folder import
- KR-5: Notion export import with CSV databases, and Settings → Import
- KR-6: export a page or a subtree to Markdown and HTML, and `export_page`
- KR-7: templates, New from template, and `create_from_template`

## KR3 — the open-source release

**Owner decides, before KR-8 and KR-9 can finish:** that
`cirrus-baseline`-derived code may be published under AGPL-3.0
(sourceplane's say-so, KR-A); the public name (KR-B); whether self-hosting
without Orunbase must be documented (KR-C); history rewrite or fresh history
if the scan finds a live secret (KR-D); a private address for security
reports; and making the repository public.

**Done when**
- `LICENSE` (AGPL-3.0), `CONTRIBUTING.md` and `docs/self-host.md` are on `main`, and the README names the licence
- someone with a clean Orunbase workspace and Cloudflare account followed the guide to a working stage, and the fixes they needed are in it
- gitleaks over the full history reports nothing live, recorded with the command and the commit count
- the public name is decided and applied
- keeper-sharing KS-6 has passed, and the repository is public
- `keeper-core` and this epic read `state: completed`, and parity rows 1 and 34-37 are verified on prod

Tasks:
- KR-8 (owner gate): AGPL-3.0 licence, CONTRIBUTING.md and the self-host guide
- KR-9 (owner): the full-history secrets scan, the name, and the repository made public

## Sequencing note

KR-1 and KR-2 share the owner's domain; the email path of KR-1 cannot finish
before the zone exists, so the two may land as one pull request. KR-3 needs
nothing but the owner. KR-4 needs keeper-files (R2 upload, `kp_files`) and
keeper-mcp (`packages/blocks` Markdown → blocks). KR-5 needs keeper-databases
for CSV tables. KR-6 needs keeper-sharing's `blocksToHtml` (KS-9) for HTML and
its access function for subtrees; Markdown export can land before it. KR-7
needs keeper-databases for database templates. KR-9 is the last task of the
roadmap's core: it does not start until every KP-derived epic's done-when is
true and KS-6 has passed, because the repository going public is the moment
any leak becomes everyone's.
