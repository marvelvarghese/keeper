# api-edge — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/api-edge`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `projects-worker`, `events-worker`, `config-worker`, `webhooks-worker`, `billing-worker`, `integrations-worker`, `identity-worker`, `membership-worker`, `metering-worker`, `notifications-worker`, `pages-worker`, `mcp-worker`, `meetings-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`, `WIRING_CLOUDFLARE_KV_STAGE`, `WIRING_CLOUDFLARE_KV_PROD`.
- **`PLATFORM_DB`** is a D1 binding. SQLite types apply: timestamps are
  ISO-8601 text, JSON is text, booleans are 0/1, and there is no
  interactive transaction (see `packages/db/src/d1`).

## Pages routes

`src/pages-facade.ts` forwards `/v1/organizations/{org}/pages…`, `/trash`,
`/favorites…` and `/recents` to `pages-worker` (binding `PAGES_WORKER`) with
the path and query string unchanged, the actor headers, and the request body
on `POST` and `PATCH`. The body is passed on as a stream and never read at the
edge, so there is no edge-side size limit; pages-worker enforces its own.

A document save (`POST …/pages/{id}/doc`) differs from every other write in
two ways:

- **Rate limit.** It is counted under its own family, `pages_doc`: 240 a
  minute per bearer token and 3000 a minute per organization, against 60 and
  300 for the `pages` family and most others. An editor autosaves every second
  or two and a session token is shared by all of a person's tabs.
- **Idempotency.** It passes `{ idempotency: "off" }` to `replayOrExecute`: an
  `Idempotency-Key` header on it is ignored, not validated and not forwarded,
  and the response is never stored. Merging a Yjs update twice is a no-op, so
  a retry needs no replay store — and a stored answer would be a stale `seq`
  and diff of up to a megabyte, at one KV write per save.

## Replays

`replayOrExecute` (`src/idempotency.ts`) keeps the answer to a write that has an
`Idempotency-Key` for 24 hours. The key belongs to the caller (KR-18): the edge
resolves who asks first, and looks up by caller, method, address and key. A
caller who is not signed in gets a 401 with nothing looked up or kept. The
facade then asks for the same request and has the answer already. An answer
that is a secret, such as a GitHub token, is made fresh each time.

## Meetings routes

`src/meetings-facade.ts` forwards `/v1/organizations/{org}/meetings` (`GET`,
`POST`) and `/v1/organizations/{org}/meetings/{id}` (`GET`) to
`meetings-worker` (binding `MEETINGS_WORKER`), the same way: path and query
unchanged, the actor headers, the body as a stream on `POST`. They count in
their own family, `meetings`: 120 a minute per bearer token and 1200 per
organization. A create keeps the baseline's `Idempotency-Key` replay, so a
retried create makes one meeting and one page. Any other path under
`/meetings` answers 404 at the edge.

KG-8 adds `PATCH …/meetings/{id}` (a meeting's default template) and the
templates, `/v1/organizations/{org}/meeting-templates` (`GET`, `POST`) and
`…/meeting-templates/{id}` (`PATCH`, `DELETE`), forwarded the same way to
meetings-worker and counted in the `meetings` family. `PATCH` bodies stream
through like `POST`'s. Who may write a template is meetings-worker's check
(`meeting.template.manage`), not the edge's.
**The live socket (KG-6)**, `GET …/meetings/{id}/live` with `Upgrade:
websocket`, is handled by `src/meetings-live.ts`, not the replay chokepoint.
A browser WebSocket cannot set `Authorization`, so the token arrives as the
subprotocol `bearer.<token>` beside `keeper.v1` (or as `Authorization` from
a client that can set it). It is resolved exactly as the header is
(`resolveActor`; agent `kpa_` tokens refused), and never crosses: the
forwarded upgrade carries the actor headers and `keeper.v1` only, and the
101 the edge answers accepts `keeper.v1` alone. The upgrade skips idempotency
and counts once, first, in `meetings_live` — 10 a minute per token, 200 per
organization, in the durable limiter although it is a GET. The edge relays
the socket (its own `WebSocketPair`, frames both ways, both ends closed
together) so that it can close it: every 60 s it asks identity-worker about
the token past the actor cache, and on 401/403 sends `{"type":"closed",
"reason":"token_revoked"}` and closes with 4401; an identity outage does not
close it. `index.ts` returns a 101 as it is (no CORS headers: rebuilding the
response would drop its socket). Nothing logs the token.

## Auth routes

`src/auth-facade.ts` passes `{ idempotency: "off" }` for everything under
`/v1/auth`: an `Idempotency-Key` header is ignored, not validated and not
forwarded, and no answer is stored: these hold session tokens, codes and
profiles. A retried sign-in therefore runs again: a second `login/start` sends
a second code, and a second `login/complete` is told the code was used.

## Limits without a session

Routes with no session are counted per client IP. `GET /health` answers 120 a
minute, and the billing provider's webhook 600 a minute (KR-21); past that it
is a 429.

## Single sign-on routes

`src/auth-facade.ts` forwards the sign-in steps under `/v1/auth/sso/…` and
`/v1/auth/joinable-workspaces` to identity-worker, in the family `sso` (60 a
minute per caller, 300 per organization). A provider's form post
(`…/saml/{sso}/acs`) passes through as it came, with the browser's cookie, and
a redirect is given to the browser rather than followed. `src/org-facade.ts`
forwards `/v1/organizations/{org}/domains…` and `…/sso/connections…` to
identity-worker with the actor headers. Solo mode answers all of them 404.

## SCIM

`src/scim-facade.ts` answers `/scim/v2/{org}/…` for a workspace's identity
provider (keeper-teams KT-7). It takes a SCIM token (`scim_…`) and nothing
else, and `src/resolve-actor.ts` refuses that token on every other route.

1. Counted by client address (`scim_ip`, 1,200 a minute), before the token is
   looked up.
2. The token is asked of identity-worker (`POST /v1/internal/scim/resolve`) on
   every request, never cached: revoking one stops it at once. Unknown is 401;
   identity-worker being down is 503.
3. The workspace in the path must be the token's, or the answer is 404.
4. Counted by token (`scim`, 300 a minute; 600 for the workspace).
5. `Users` goes to identity-worker, `Groups` to membership-worker, with the
   token as the actor (`x-actor-subject-type: scim`). `ServiceProviderConfig`,
   `ResourceTypes` and `Schemas` are answered here.

Errors have SCIM's shape. There is no CORS: a provider's server calls this.
Settings' own routes, `/v1/organizations/{org}/scim/tokens…`, are in
`src/org-facade.ts`; the answer that has a new token is never kept for
idempotency. Solo mode answers all of it 404.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.
