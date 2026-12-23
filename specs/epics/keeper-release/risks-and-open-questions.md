# keeper-release — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided, with why),
**ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now),
**OPEN** (the owner's call; says who decides).

## KR-A — publishing baseline-derived code (OPEN, the owner and sourceplane)

Keeper is built from `cirrus-baseline baseline-v29`, which carries no
licence file. Most of the repository (the twelve baseline Workers, the
packages, the tooling, `ai/context`) is baseline code. Publishing it under
AGPL-3.0 needs sourceplane's permission. **The owner must provide:** a
written yes from sourceplane (or the owner, if the owner speaks for
sourceplane) that the baseline-derived code may be published under
AGPL-3.0. Without it, KR-8 does not land the licence and KR-9 does not
publish. The fallback, publishing only Keeper's own code, does not run on its
own and is not offered.

## KR-B — the name (OPEN, the owner)

Keeper Security sells a password manager called Keeper, a registered
software trademark (keeper-core KP-Q). A public open-source "Keeper" for
notes invites a dispute and is hard to search for. **The owner must decide:**
keep "Keeper", or a public name (for example "Keeper Notes", or a new one).
Recommendation: a distinct display name, applied to `productname`, the app's
copy, the mark and the README, keeping internal identifiers (`keeper-*`
Workers, D1 names, the repository) so nothing redeploys under a new name.

## KR-C — self-hosting needs Orunbase (OPEN, the owner)

The guide stands Keeper up with `orun baseline new` and the Orunbase
pipeline, because that is how every Worker, migration and secret is deployed.
A stranger therefore needs an Orunbase workspace. An open-source project
whose only deploy path is one vendor's platform will be called out for it.
**The owner must decide:** whether that is acceptable for the release, or a
plain `wrangler` path (render configs, create D1/KV/R2, apply migrations,
deploy in order) must be written and tested first, which is a further epic's
worth of work.

## KR-D — a secret in history (OPEN if found, the owner)

If the full-history scan finds a live secret: rotate it first (always). Then
**the owner chooses:** rewrite history (breaks every clone and PR link) or
publish a fresh single-commit history (loses provenance). If the scan is
clean, the full history is published.

## KR-E — prod sign-in waits on the owner (RISK)

Until the owner provides a domain or OAuth credentials, prod has no sign-in,
so no parity row can be verified on prod and every epic verifies on stage.
STATE.md says so. Each epic's close-out records "verified on stage, prod tick
pending KR1".

## KR-F — the inherited OAuth client ids (RISK)

The prod `GOOGLE_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_ID` came with the
baseline build. If they belong to another product's OAuth apps, signing in
to Keeper with them would show that product's consent screen, or fail on the
redirect. KR-1 replaces them with the owner's clients unless the owner
confirms they are theirs.

## KR-G — Email Service needs Workers Paid (OPEN, the owner)

Cloudflare Email Service sending requires the Workers Paid plan on the
account. That costs money, so it is the owner's call. Without it, Google
OAuth is the only prod sign-in, and invitations and guest shares cannot be
emailed (keeper-sharing's guests then work only by sharing the link by hand).

## KR-H — the notepool leftovers (RISK until KR-3)

The first build's identity worker is still public on workers.dev and trusts
`x-actor-*` headers, the hole KP-8 closed for Keeper. It holds only test
accounts, but it is a live, unauthenticated route on the same Cloudflare
account. **The owner must:** delete the GitHub repository
`marvelvarghese/notepool`, the Orunbase workspace `notepool`
(`ws_E6DGPGYZ`), every `notepool-*` Worker in the Cloudflare account, and the
D1 databases `notepool-stage` and `notepool-prod`. An agent lists them first
(read-only) so the owner deletes exactly those and nothing of Keeper's.

## KR-I — import size and Worker limits (RISK, mitigated)

A Notion export with images can be hundreds of megabytes. The zip is read by
range, never whole; a step handles 25 entries or 20 seconds; images over
keeper-files' per-file cap become error lines. The 500 MB zip cap also
depends on keeper-files' upload path accepting that size; if its cap is
lower, the import screen says the lower number.

## KR-J — Notion's export format drifts (ACCEPTED)

Notion's Markdown & CSV export is not a documented contract; file naming has
changed before. The importer keys on the 32-hex id suffix and falls back to
plain names. A fixture export is committed under the tests so a change shows
up as a failing fixture when someone refreshes it.

## KR-K — import writes through the merge (RESOLVED)

Writing `kp_page_docs` and `kp_blocks` rows directly would be faster. It
would also be a second writer of page content, which keeper-core forbids:
the projection, versions and (with keeper-sharing) the search row and links
are kept in step only by `mergeUpdate`. Import uses it, unseeded, one page at
a time.

## KR-L — DEBUG_DELIVERY on prod (RESOLVED)

Rejected as a shortcut to prod sign-in: it returns sign-in codes in the API
response, so anyone could sign in as anyone by typing their address.

## KR-M — a daily job that deletes (RISK, KR-11)

A wrong condition would sign people out or remove history that is still
needed. Mitigations: a session or code is deleted only when it is both old and
expired; the tests hold rows on each side of both edges; the task gets an
independent review before it merges; and Keeper is younger than 12 months, so
the first real deletion is months after the deploy. Stage is checked with
back-dated rows of a throwaway account.

The 12 months is a choice, not a legal figure. The owner's lawyer confirms it
with the privacy page; changing it is one constant.
