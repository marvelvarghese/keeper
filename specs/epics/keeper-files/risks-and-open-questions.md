# keeper-files — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a
mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we
carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence),
**OPEN** (the owner's call; says who decides).

## KF-A — R2 on the Cloudflare connection (OPEN, the owner decides)

The workspace's Cloudflare connection (`Marvelvarghese18`) is known to mint
`workers-deploy` (Workers, KV), `d1-edit` (D1) and `account-id`. Nothing in
the repository uses R2, and the composition notes that the brokered deploy
token has no R2 permission. Whether the connection offers an `r2-data`
template, and whether a token from it can create a bucket (not only read and
write objects), is unverified.

KF-1 checks first (`orun integrations …`, or a `plan-only` run of the new root
on its PR, which refreshes against the live API). Three outcomes:
1. `r2-data` exists and can create buckets: KF-1 lands as designed.
2. It exists but is object-only: the owner creates the two buckets once in the
   dashboard, and the root adopts them (`adopt.tf`) and only publishes wiring.
3. It does not exist: **the owner** either widens the connection (preferred)
   or accepts the fallback: a KV namespace `keeper-files-<env>` added to
   `infra/terraform/cloudflare-kv` (whose `workers-deploy` token already
   applies KV), a KV `FileStore`, and a 25 MiB file cap (KV's value limit). KV
   reads are eventually consistent across locations for up to a minute, which
   a just-uploaded image viewed from another continent could hit. Moving to
   R2 later is a binding change and a copy job.

keeper-core's KP-J said "no fallback". This epic changes that so KP1 can close
without waiting on the connection.

## KF-B — downloads through the edge (RESOLVED)

Signed edge URLs checked by `pages-worker` (design §3). Rejected R2 presigned
URLs (extra key pair, a second public host, a token scope we may not have) and
bearer-only downloads (an `<img>` cannot send `Authorization`). Cost: every
byte passes the edge and `pages-worker`, which Workers do not bill as
bandwidth; a `Cache-Control: private` answer means no shared caching, which is
right for workspace files.

## KF-C — a signed URL is a bearer for an hour (ACCEPTED)

Whoever holds a download URL can fetch the file until it expires, even after
leaving the workspace. One hour, per-file signatures, no listing, and
`Cache-Control: private` bound it. Shorter lifetimes make video seeking fail
mid-stream. Rotating `FILE_URL_SECRET` revokes every outstanding URL at once.

## KF-D — files that serve script (RESOLVED)

An uploaded HTML or SVG served inline from the edge's origin would run in it.
Every answer carries `nosniff` and `Content-Security-Policy: sandbox`, and only
a short list of raster image and video types is ever `inline`; the rest,
including SVG, are attachments. The `Content-Type` comes from the row, never
from sniffing.

## KF-E — the server schema must match the browser's (RESOLVED, with a test)

A block type the server editor does not know is dropped from the projection,
and one the browser does not know is deleted by y-prosemirror when the page
loads. Custom types live in `packages/blocks`, both sides build from it,
`typecheck` fails on a missing type, and `tests/blocks` compares the server
schema with `KEEPER_BLOCK_TYPES`. Deploy order still matters: the app and
`pages-worker` deploy from one merge, but in separate lanes. If the app is live
first, a callout typed in that window is kept in the document and missing from
the projection until the next merge after `pages-worker` deploys, which
rebuilds it. No data is lost.

## KF-F — link previews make the server fetch arbitrary URLs (RISK, mitigated)

A preview route is a server-side request forgery surface. Workers cannot reach
private networks, but could reach other public services in the account. The
route allows only `http`/`https`, refuses IP literals and `localhost`,
re-checks each of at most three redirects, times out in five seconds, reads at
most 256 KB of `text/html`, is rate-limited in the `pages` family, and returns
only four text fields. No image is fetched.

## KF-G — old "Untitled" sub-page links (ACCEPTED)

Links inserted before KF-8 are plain links with the text "Untitled". Rewriting
them would be a client writing to documents on load. They stay; there are few,
all on stage.

## KF-H — orphaned files (ACCEPTED)

A file whose block is deleted keeps its object until its page is deleted for
good. Garbage collection needs a scan of every document for `keeper://file/`
references and belongs with storage quotas, which no epic has yet.

## KF-I — synthetic drag tests passed while real drags may not (RISK)

HTML5 drag and drop behaves differently under real pointer input (drag image,
`dragover` cadence, drop on the gap between rows). KF-9 drives the stage app
with real pointer drags and records each case; any failure gets a fix with a
unit test of the drop computation in `lib/page-tree.ts`. On touch screens the
tree has no drag (HTML5 drag needs a mouse); the row's "…" menu has Move to.
