# keeper-sharing — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided, with why),
**ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now),
**OPEN** (the owner's call; says who decides).

## KS-A — a read path that skips the access function (RISK, mitigated)

The classic leak in Notion clones. Mitigation: one function; the
route-table test that fails when a page-data handler does not call it; the
three leak tests (the tree with breadcrumbs, recents, favourites and
backlinks; search by title, body and FTS syntax; MCP by list, search, read and
query); KS-6's independent review of every call site; and STATE §5's review
on every pull request in KS2-KS4.

## KS-B — FTS syntax as a way out of the tenant (RESOLVED)

`kp_search_fts` holds every workspace, fenced by an `org` column token. A
raw query could add `OR org:…`. The query is rebuilt from quoted words, never
passed through, and the statement also joins `kp_search_docs.org_id`. A test
tries the escape.

## KS-C — guests matched by email (RISK, mitigated)

A guest grant matches `x-actor-email`. That is safe only if every email
identity has proven it owns the address. Email-code sign-in proves it. The
review (KS-6) checks the OAuth path in identity-worker: a provider email that
the provider does not mark verified must not become `x-actor-email`, or a
guest grant can be claimed by anyone who registers that address with a
provider. If it can, KS-6 fixes identity-worker before KS3.

## KS-D — guest is not a membership role (RESOLVED)

See design.md §2.2. The CHECK constraints in `020_membership_core` make a new
role a table rebuild the runner cannot do safely, and a role would count
guests as members and list them to everyone. A guest is a person with email
grants and no membership.

## KS-E — the access walk per request (RISK, mitigated)

Every request adds one recursive query. A chain is at most 64 pages deep and
the ids go in as one JSON parameter. The tree, search and favourites ask for
many pages at once. Measured in KS-4 on stage against the KP1 baseline; if a
page open slows by more than 30 ms at the edge, the next step is caching the
membership and policy answers per request, not caching access across
requests (a cache is how revocations get missed).

## KS-F — revocation while a socket is open (RISK, mitigated)

A grant removed while its holder has the page open in a live room. pages-worker
tells the room to re-check its sockets when grants change, and sockets
re-check every five minutes anyway. The edge caches a session's actor for 30
seconds, which bounds how long a removed member keeps HTTP access.

## KS-G — backlinks for pages nobody edits (ACCEPTED)

Links live in inline content, not in `kp_blocks`, so the migration cannot
backfill them. A page gets its links on its next merge or its next open. With
a young workspace this is a handful of pages.

## KS-H — FTS5 and D1 exports (RISK)

`wrangler d1 export` has not supported virtual tables. A full export of the
prod database could fail once `kp_search_fts` exists. D1 Time Travel is the
restore path and is unaffected. If an export is ever needed, drop and rebuild
the index around it (the search migration's backfill rebuilds it). Recorded
in `apps/pages-worker/docs/runbook.md` by KS-1.

## KS-I — published pages and crawlers (RESOLVED)

Default noindex, in the first server-rendered HTML, and `X-Robots-Tag` on
every public API response. Only a full-access holder can allow indexing,
per page. A client-side toggle was rejected (design §2.3).

## KS-J — the public route behind the console's server render (RISK)

The console Worker fetches the public route for every visitor. Through
workers.dev every visitor would share the console Worker's address and
one rate bucket. The plan is a service binding from the console Worker to
api-edge that forwards the visitor's `cf-connecting-ip`; external callers
cannot forge that header because Cloudflare sets it at ingress.
`apps/web-console-next/wrangler.jsonc` is committed, not rendered, and has no
per-environment sections today, so the binding's target per environment is
the open part. KS-10 verifies it on stage first; if the binding cannot be
set per environment, the fallback is a per-slug bucket with a higher cap
plus the 60-second cache.

## KS-K — owners and restricted pages (OPEN, the owner decides)

As built here, a workspace owner cannot read a restricted page they were not
given (Notion's behaviour), but can see the titles of restricted pages whose
every full holder has left, and reclaim them with an audit event. The other
choices: owners see everything (simpler, and no page is ever lost, but
"restricted" means less), or no reclaim at all (a page can be lost for good).
The owner of the Keeper product decides before KS-7 lands; the design
assumes the middle choice.

## KS-L — a guest gets a workspace of their own (ACCEPTED)

`FIRST_WORKSPACE` gives anyone who signs in without a workspace one of their
own, guests included. A guest therefore lands in their own empty workspace
with the shared one in the switcher, unless the link took them straight to
the shared page (it does). Notion does the same. Changing identity-worker to
skip it for people with grants would couple identity to pages; not worth it.

## KS-M — inline databases and rows on published pages (SETTLED)

A published page shows an inline database as its title and "Not published".
Publishing rows means a public query route with its own leak surface; it is
out of scope until someone asks.
