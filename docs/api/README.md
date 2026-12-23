# The Keeper API

Everything the app does to pages and databases, over HTTPS and JSON. This
guide is the overview; [openapi.yaml](openapi.yaml) has every route, and the
API serves the same document at `GET /v1/openapi.json`. The events a webhook
can get are in [events.md](events.md).

Base URL: `https://keeper-api-edge-prod.cookpool.workers.dev`

## A first request

In the app, an owner or admin opens Settings → API keys and chooses New key.
The key is shown once: keep it in an environment variable.
It stops working when whoever made it leaves the workspace.

```bash
export KEEPER_URL=https://keeper-api-edge-prod.cookpool.workers.dev
export KEEPER_KEY=…      # the key
export KEEPER_ORG=org_…  # the workspace

# Who is this key?
curl -s "$KEEPER_URL/v1/auth/resolve" -H "Authorization: Bearer $KEEPER_KEY"

# A page with content
curl -s "$KEEPER_URL/v1/organizations/$KEEPER_ORG/pages" \
  -H "Authorization: Bearer $KEEPER_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: weekly-2026-01-05" \
  -d '{"title":"Weekly notes","content":{"markdown":"# This week\n\n- Ship the API"}}'

# Add to it, then read it back
curl -s "$KEEPER_URL/v1/organizations/$KEEPER_ORG/pages/$PAGE/content" \
  -H "Authorization: Bearer $KEEPER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"markdown":"## Update\n\nDone."}'
curl -s "$KEEPER_URL/v1/organizations/$KEEPER_ORG/pages/$PAGE/content?format=markdown" \
  -H "Authorization: Bearer $KEEPER_KEY"
```

## Keys

Send the key as `Authorization: Bearer <key>`. A key is a member of one
workspace, with a role of its own, and never does more than the role of the
person who made it allows. A Read key (`viewer`) reads; a Read and write key (`builder`) also writes.
Neither sees a restricted page until someone with full access shares the page
with the key, from the page's Share menu. A page's share never gives a key
more than its own access, and a key cannot connect an agent or create a workspace. Revoking a key ends it for good, within 30 seconds.

A key can do whatever its role allows, so treat it as a password: keep it on a
server, out of a repository and out of a browser.

## Content is Markdown

`GET …/pages/{page}/content?format=markdown` reads a page, `POST …/content`
appends to it, and `content.markdown` in a create writes a new page. An append
never changes a block that is already there, so it is safe while people type.
What a key writes is saved as a version, which a member can restore from the
page's history. There is no route that replaces a page's whole content.

A write takes at most 256 KiB, 4,000 lines and 200 blocks nested 20 deep.
Send more in several appends. Blocks that Markdown has no form for, such as a
synced block, read as a line that names them.

## Databases

A database is a page of kind `database`, and a row is a page of kind `row`.
Read the database for its properties; values are keyed by property id, so
renaming a property breaks nothing. `POST …/query` reads rows with a filter
and sorts, `POST …/rows` adds one, `PATCH …/pages/{row}/values` changes one,
and a row's text is its page's content.

## Answers and errors

A success is `{ "data": …, "meta": { "requestId", "cursor" } }`. An error is
`{ "error": { "code", "message", "details", "requestId" } }`. Branch on the
status and `code`, never on `message`; quote `requestId` when asking for help.

| Status | Meaning |
|---|---|
| 400, 422 | The request is wrong. `details.fields` names each field and why. |
| 401 | No key, or one that is not valid, has expired or was revoked. |
| 404 | It is not there, or this key may not see or change it. The two are not told apart. |
| 409 | The state does not allow it: `details.reason` says why, for example `page_in_trash`. |
| 413 | Too large. |
| 429 | Too many requests: wait for `Retry-After` seconds. |
| 5xx | Ours. Safe to retry a read, and a write that carries an `Idempotency-Key`. |

## Pagination

A list takes `limit` (at most 100) and `cursor`. The next cursor is
`meta.cursor`, or `data.nextCursor` where the route's description says so, and
is `null` at the end. A cursor is opaque: pass it back as it is, with the same
other parameters.

## Rate limits

Per key: 300 requests a minute on pages, databases, comments and search
(3,000 for the workspace), and 60 a minute on members and webhooks. Every
answer carries `X-RateLimit-Limit-identity`, `X-RateLimit-Remaining-identity`
and `X-RateLimit-Reset-identity` for the key, and the same three ending in
`-org` for the workspace.

## Idempotency

Give a `POST` an `Idempotency-Key` of your own, at most 255 characters. The
same request with the same key within 24 hours gets the first answer again and
writes nothing. A key is yours alone, and for one method and address. File uploads are not replayed.

## Webhooks

In the app, an owner or admin opens Settings → Webhooks and chooses Add
endpoint: an `https://` URL of yours on a public host, and the
[events](events.md) it gets. Its signing secret is shown once, as `whsec_…`;
rotating makes a new one. A delivery is a `POST` of

```json
{ "id": "…", "type": "page.created", "occurred_at": "2026-01-05T09:00:00.000Z", "data": { } }
```

Answer with any 2xx within 10 seconds. Anything else, a redirect included, is
tried again with growing waits, so handle the same `id` twice without harm.

Check every delivery before you read it. `X-Webhook-Signature` is `sha256=`
and the lower-case hex HMAC-SHA256 of `<X-Webhook-Timestamp>.<raw body>`; the
key is the whole secret, `whsec_` included, and the timestamp is in Unix
seconds. Compare in constant time, and refuse a timestamp more than five
minutes old. `packages/webhook-verifier` in this repository does all of it. For a day after a rotation,
`X-Webhook-Signature-Previous` carries the old secret's signature too.

## Versions

Changes within `/v1` only add: a new route, an optional parameter, a new field
or event type. Ignore what you do not know. Only what `openapi.yaml` describes
is covered; other routes of the app's work, but may change without notice.
