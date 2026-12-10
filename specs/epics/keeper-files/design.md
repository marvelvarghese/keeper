# keeper-files — design

## 0. Where KP1 stands (as built, 2026-12-10)

What exists and what this epic changes:

- `kp_pages.cover` is a nullable TEXT column and `PATCH …/pages/{id}` accepts
  `cover`, but nothing validates it and no screen sets it.
- `kp_files` is in keeper-core's design but **not in migration
  `200_pages_core`**; there is no file route, no bucket and no binding.
- `apps/web-console-next/src/components/editor/page-editor.tsx` keeps the file
  blocks in the schema and hides them from the slash menu:
  `HIDDEN_SLASH_ITEMS = image, video, audio, file, heading_4–6`.
- There is no callout and no bookmark. BlockNote's default schema has neither.
- The slash menu's "Page" inserts a plain link whose text is the literal
  `"Untitled"`; renaming the child never changes it.
- Code blocks use `@blocknote/code-block`'s highlighter, whose theme is dark
  in both app themes (`editor.css` only sets the font and radius).
- `seedDoc` in `apps/pages-worker/src/doc/merge.ts` is best effort: "a page
  whose seed failed is still a valid page with an empty document at seq 0".
  The app then creates the document's root locally, which the editor's own
  comment says must never happen (two roots).
- The sidebar tree uses HTML5 `draggable` (`components/pages/sidebar-pages.tsx`)
  and BlockNote's side menu drags blocks; KP-7 checked both with synthetic
  events only.

## 1. The resource

One new table, owned by `pages-worker` (bounded context `pages`), in migration
`210_pages_files` (or the next free number in tens when it lands; other epics
also add migrations).

```
kp_files                      one uploaded object
  id           text    UUID, shown as file_<32hex>
  org_id       text    the workspace
  page_id      text    the page it was uploaded to (authorization follows the page)
  r2_key       text    files/<org uuid>/<file uuid>; never derived from the name
  name         text    the original file name, ≤ 255 chars, for display and Content-Disposition
  mime         text    the type the browser declared, lower-cased
  size         integer bytes actually stored
  kind         text    image | video | audio | file   (from mime; decides inline vs attachment)
  created_by   text    usr_… (later agc_…)
  created_at   text    ISO-8601
  deleted_at   text    set when the page is deleted for good; the object is removed in the same request
  index (org_id, page_id), index (org_id, created_at DESC, id DESC)
```

`kp_pages.cover` keeps its column and gains a grammar, checked by
`handleUpdatePage`: `null`, `file_<32hex>` (a ready file of the same
workspace), or `preset:<name>` with `<name>` one of six gradients
(`sand`, `sky`, `sage`, `rose`, `slate`, `dusk`) drawn by the app. Anything
else answers 422.

A document refers to a file as `keeper://file/file_<32hex>` in the block's
`url` prop. That string is stable across environments, export and import; the
app turns it into a signed URL when it renders (BlockNote's
`resolveFileUrl`). Rejected: storing a signed or absolute URL in the document,
because it would expire, name one environment's host, and leak into exports.

## 2. Storage

**The bucket.** A Terraform root `infra/terraform/cloudflare-r2`, modelled on
`infra/terraform/cloudflare-d1`: `component.yaml` of `type: terraform` with
`stackName: cloudflare-r2`, `secretOutputs: "WIRING_CLOUDFLARE_R2=wiring"`,
stage and prod at `plan-only` on PRs and `apply` on push to main; and
`terraform/{main,outputs,variables,backend,adopt}.tf` with one
`cloudflare_r2_bucket.files` named `${namespacePrefix}${repo}-files-${environment}`
(`keeper-files-stage`, `keeper-files-prod`), `output "wiring"` =
`jsonencode({ files_bucket_name = … })`, and an `adopt.tf` import for a bucket
that already exists.

**The token.** As `cloudflare-d1` reads `CLOUDFLARE_D1_TOKEN` minted from the
`d1-edit` template, this root reads `CLOUDFLARE_API_TOKEN:
"secret://ws_P02N2KWX/keeper/{{ .environment }}/CLOUDFLARE_R2_TOKEN"`, a
project-rung brokered secret minted from the `r2-data` template, plus
`CLOUDFLARE_ACCOUNT_ID` and `TF_VAR_cloudflare_account_id` as the D1 root
has them. Whether the workspace's Cloudflare connection (`Marvelvarghese18`)
offers `r2-data`, and whether that token may create buckets, is not known:
see KF-A, which is open and decides between R2 and the fallback.

**The binding.** `pages-worker`'s `wrangler.template.jsonc` gains
`"r2_buckets": [{ "binding": "FILES", "bucket_name":
"@@wiring(cloudflare-r2/<env>:files_bucket_name)@@" }]` in stage and prod;
`component.yaml` gains `wiringComponents: "cloudflare-d1,cloudflare-r2"`,
`WIRING_CLOUDFLARE_R2_STAGE/PROD` under `secretEnv`, fixture entries, an
enforced `dependsOn: cloudflare-r2` (advisory on PRs), and
`skipResourceProvisioning: true` (wrangler's provisioning reads every R2
binding over the API, which the brokered `workers-deploy` token cannot).

**One seam.** `apps/pages-worker/src/files/store.ts` defines
`FileStore { put(key, stream, size, mime), get(key, range?), delete(keys) }`
with an R2 implementation over `env.FILES`. Handlers never touch the binding
directly, so the KF-A fallback (a KV implementation over a namespace in
`infra/terraform/cloudflare-kv`, whose token already applies KV) is a binding
and one file, not a rewrite.

## 3. The API

All routes in `pages-worker`, in the baseline `{ data, meta }` envelope.
Authorization is the workspace role through `isAllowed`, with the file's page
as the resource. A deny is 404 `not_found`, as everywhere.

```
POST   /v1/organizations/{org}/pages/{id}/files        raw body = the file      page.update
         headers: content-type (the mime), content-length (required), x-file-name (URI-encoded)
         → 201 { file: PublicFile }
GET    /v1/organizations/{org}/files/{fileId}                                    page.read on file.page_id
         → { file: PublicFile, downloadUrl, expiresAt }
GET    /v1/files/{fileId}/content?exp=<unix s>&sig=<base64url>   no session; the signature is the authorization
         → the bytes, streamed from the store; Range supported
POST   /v1/organizations/{org}/pages/{id}/seed                                   page.update
         → { seq }   seeds the document only if it is still at seq 0
POST   /v1/organizations/{org}/link-previews   { url }                            page.read (any page)
         → { preview: { url, title, description, siteName } }
```

`PublicFile = { id, orgId, pageId, name, mime, size, kind, url:
"keeper://file/file_…", createdBy, createdAt }`, added to
`packages/contracts/src/pages.ts` with `FILE_MAX_BYTES = 50 MiB` and error
codes `file_too_large` (413) and `unsupported_media` (415, for an empty or
missing type).

**Upload.** The edge streams the body, unread, as it already does for
document saves. `pages-worker` refuses a missing or oversized
`content-length` before reading, then pipes the body through a counting
`TransformStream` into `FileStore.put`, aborting and deleting the object if
the count passes the declared length or the cap. The `kp_files` row is
inserted only after the object is stored, so a row always has bytes behind
it; an object whose row insert failed is deleted in the same handler. 50 MiB
sits under the Workers request body limit (100 MB) with room to spare.

**Download, signed and proxied.** `downloadUrl` is
`https://<edge>/v1/files/{fileId}/content?exp=…&sig=…` where `sig` is
HMAC-SHA256 over `file_<hex>|org_<hex>|exp` with `FILE_URL_SECRET`, a runtime
secret of `pages-worker` only, valid for one hour. `pages-worker` checks the
signature in constant time and the expiry, reads the row (a deleted file is
404), and streams the object with `Content-Type` from the row,
`X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`,
`Cache-Control: private, max-age=<seconds to exp>`, and
`Content-Disposition: inline` only for `image/png|jpeg|gif|webp|avif` and
`video/mp4|webm`; everything else, SVG included, is `attachment`.

Decision: proxy downloads through the edge with Keeper's own signature.
Rejected alternatives:
- R2 presigned URLs (S3 API): need an R2 access key pair as two more runtime
  secrets, a token scope this account may not grant (KF-A), and put a second
  public host (`<account>.r2.cloudflarestorage.com`) in front of user data.
- A bearer-authenticated download only: an `<img src>` cannot send the
  `Authorization` header, the app has no cookies, and fetching every image as
  a blob into an object URL defeats the browser cache and video streaming.
- A public bucket: any leaked key is a permanent public link.
The cost of proxying is that bytes pass through two Workers; Workers do not
bill for bandwidth, and streaming costs no memory.

**The edge.** `apps/api-edge/src/pages-facade.ts` adds the two org-scoped
routes and the seed and link-preview routes to `ROUTES`; uploads get a new
rate-limit family `files` (identity 30/min, org 300/min) and skip the
idempotency store (a body is not replayable). The signed content route is a
new public facade, `src/files-facade.ts`, matched before the authenticated
facades like `/ingress/github/*`: no `resolveActor`, family `files_read` keyed
on the client IP (anonymous bucket, 600/min), `Range` and `If-None-Match`
forwarded, and the response passed through with its headers. `cors.ts` adds
`x-file-name` to `ALLOWED_HEADERS`.

**Seed guard.** `ensureSeeded` in `merge.ts` reads the document inside its
retry loop and returns at once when `seq > 0`; only at `seq = 0` does it build
the one-paragraph update against the empty document and save it expecting
`seq = 0`. The existing `seedDoc` cannot be reused for this: `mergeUpdate`
re-applies the same update on top of a winner's document after a lost race,
so two concurrent seeds built against an empty document would leave two roots.

**Link previews.** `pages-worker` fetches the URL itself: `http` or `https`
only, no IP-literal or `localhost` hosts, at most three redirects each
re-checked, five seconds, the first 256 KB of a `text/html` answer, and reads
`og:title`, `og:description`, `og:site_name` and `<title>`. No preview image is
fetched or stored, so a page never hotlinks a third party (which would show
every reader's IP to that site). A failure is not an error: the answer is the
URL with a null title, and the bookmark shows the hostname.

## 4. The block schema (`packages/blocks`, new)

A new package `@saas/blocks` (component `blocks`, tests in `tests/blocks` with
`profile: verify`). In this epic it holds the schema only; keeper-mcp adds the
Markdown conversion beside it.

- `@saas/blocks/schema` exports the configs of Keeper's custom types as plain
  data (`type`, `propSchema`, `content`), and `KEEPER_BLOCK_TYPES` /
  `KEEPER_INLINE_TYPES`, the full lists of block and inline types a page may
  hold: BlockNote's defaults plus the custom ones below.
- `@saas/blocks/server` builds a `BlockNoteSchema` from those configs with
  `createBlockSpec` / `createInlineContentSpec` and stub renderers (the server
  converts Yjs ↔ blocks and never renders). `pages-worker`'s `getEditor()`
  calls `ServerBlockNoteEditor.create({ schema: keeperServerSchema })`
  instead of the default schema.
- The app builds its React specs (`createReactBlockSpec`,
  `createReactInlineContentSpec`) from the same configs in
  `components/editor/schema.tsx`, typed with `satisfies Record<KeeperBlockType, …>`
  so a type missing on either side fails `typecheck`.

The custom types:

| Type | Kind | Props | Content |
|---|---|---|---|
| `callout` | block | `emoji` (default 💡), `backgroundColor` (default `gray`), `textColor` | inline |
| `bookmark` | block | `url`, `title`, `description`, `siteName` | none |
| `pageLink` | inline | `pageId` (`pg_…`) | none |

**Why the server must know them.** `editor.ts` warns that y-prosemirror
deletes, from the document it reads, any node its schema cannot build. The
projection reads a throwaway copy, so an unknown callout survives in
`kp_page_docs` but has **no row in `kp_blocks`**, which is what search (KP5),
MCP `get_page` (keeper-mcp) and export (KP6) read. So the callout, bookmark
and page-link types are registered in `apps/pages-worker/src/doc/editor.ts`
in the same PR as in the app, and a pages-worker test merges a document
holding each and asserts its projection row (`type = "callout"` with its text;
`bookmark` with its `url` in `props`). A test in `tests/blocks` asserts the
server schema's block and inline types equal `KEEPER_BLOCK_TYPES` and
`KEEPER_INLINE_TYPES`.

**Projection of a page link.** `project.ts` writes nothing into `text` for a
`pageLink` (the title lives in `kp_pages`, not the document) and adds the
linked ids to the block's `props` as `pageLinks: ["pg_…"]`, so backlinks (KP5)
and Markdown (keeper-mcp) can find them without reading the document.

Rejected: keeping the browser on BlockNote's default schema and building the
callout as a styled quote. It would ship faster, but "turn into callout" and
the emoji would not round-trip, and every later custom type would face the
same choice.

## 5. The app

In the language of `docs/keeper/ui-brief.md`.

- **Slash menu.** `HIDDEN_SLASH_ITEMS` drops `image`, `video` and `file`;
  `audio` and `heading_4–6` stay hidden (not in the parity rows). New items:
  "Callout" and "Bookmark" in Basic blocks.
- **Image, file, video.** The editor gets `uploadFile(file, blockId)` that
  calls `client.pages.uploadFile(org, pageId, file)` and returns the
  `keeper://file/…` URL, and `resolveFileUrl(url)` that turns it into a
  signed URL from `client.pages.getFile`, cached in memory until five minutes
  before it expires. Drop and paste of an image upload it in place. While a
  file uploads the block shows BlockNote's own progress state; a failure
  leaves an empty file block with "Upload failed" and a retry. Files over
  50 MiB are refused before upload with a toast "Files can be up to 50 MB".
- **Bookmark.** Pasting a bare URL on an empty line offers "Bookmark" in a
  small menu, as Notion does; the block shows title, one line of description
  and the hostname in faint text, a 6px-radius border, no image. It is filled
  from `POST …/link-previews` when inserted and is not refreshed afterwards.
- **Callout.** A soft-filled box (background token by colour, 4px radius,
  16px padding) with the emoji at the left; clicking the emoji opens the
  existing `icon-picker.tsx`. Colour through the block menu's existing colour
  picker.
- **Covers.** Hovering above the title shows "Add icon" and "Add cover" as
  quiet buttons. A cover is 30vh tall (max 280px), full content width; on
  hover it shows "Change cover" and "Remove" bottom-right. "Change cover"
  opens a popover with two tabs: Gallery (the six presets, drawn as CSS
  gradients with light and dark variants) and Upload. The page content starts
  closer to the cover, per the UI brief.
- **Sub-page link.** The slash menu's "Page" inserts a `pageLink` node. It
  renders as the child's icon and live title from the TanStack Query cache
  (`use-pages.ts`), underlined like a link, "Untitled" in faint colour when
  empty, and a trashed child shows struck through in faint colour. Clicking
  navigates. Existing plain links with the text "Untitled" are left alone.
- **Code blocks.** `codeBlockOptions` is given a light and a dark Shiki theme
  (`github-light` / `github-dark`), switched with the app theme through the
  highlighter's CSS variables; the block background uses the hover-fill token.
- **The seq-0 guard.** `PageEditor` checks `seq` from `getDoc`: when it is 0
  and the page is editable it calls `client.pages.seed` and reloads the
  document before mounting the editor; if seeding fails it shows "Couldn't
  open this page" with a Retry button and never mounts an editor on an empty
  document. A read-only page at seq 0 shows an empty page with no editor.

## 6. Events, secrets and Cloudflare resources

- Events through `appendEventWithAudit`: `file.uploaded` (public ids, name,
  size, mime; never the key), `file.deleted`.
- Runtime secret `FILE_URL_SECRET` for `pages-worker`, generated in its
  `preDeployCommand` when absent (the config-worker precedent for
  `SECRET_ENCRYPTION_KEY`) and declared in `parameters.runtimeSecrets` and
  `spec.optionalSecretEnv`. Rotating it invalidates outstanding URLs, which
  the app re-requests.
- Cloudflare: one R2 bucket per environment (`cloudflare-r2`). No KV, no DO.
- Permanent delete of a page (`DELETE …/pages/{id}?permanent=1`) deletes its
  files' objects and marks the rows, in the same request. A file whose block
  was removed stays until its page is deleted; garbage collection of
  unreferenced files is out of scope.

## 7. Parity rows

| # | Row | This epic |
|---|---|---|
| 1–5, 7, 11, 13, 14 | sign-in, Home, workspaces, nesting, tree drag, text and lists, slash and shortcuts, favourites and recents, trash | built in KP1; verified on prod in KF-10 (row 5 after KF-9) |
| 6 | icon and cover | covers in KF-7 |
| 8 | toggles, quotes, callouts, dividers | callout in KF-4 |
| 9 | code with highlighting, a simple table | light theme in KF-8 |
| 10 | image, file, bookmark | KF-5, KF-6 |
| 12 | drag blocks, turn into, colour | drag checked with real pointers in KF-9 |

## 8. Where this departs from keeper-core

- keeper-core put `kp_files` in KP1's migration; it was not built, and lands
  here as its own migration.
- keeper-core's `POST /files → signed upload` becomes an upload streamed
  through the edge, and its "signed URL" is Keeper's HMAC over an edge route,
  not an R2 presigned URL (§3).
- keeper-core's KP-J said "no fallback: files need object storage". This
  epic keeps a fallback (KV behind `FileStore`, 25 MiB cap) so KP1 can close
  if R2 is refused, and says so in KF-A.
- keeper-core's KP-F said versions live in R2. As built they are in D1
  (`kp_page_versions.state_b64`); this epic does not move them.
- keeper-core named `packages/blocks` for Markdown in KP2. It is created here,
  earlier, for the shared schema; keeper-mcp adds Markdown to it.

## 9. Out of scope

Audio blocks; image resizing or cropping beyond BlockNote's own width handle;
cover repositioning; uploaded images as page icons; thumbnails; virus
scanning; per-workspace storage quotas and billing; garbage collection of
files no block refers to; embeds (keeper-blocks); exporting files (KP6).
