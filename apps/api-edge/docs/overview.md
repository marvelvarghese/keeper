# api-edge

Cloudflare Worker for the API edge Runtime

Part of the keeper runtime: a Cloudflare Worker deployed per environment (`stage`, `prod`; `dev` is verify-only). Not publicly routable — reached only through `api-edge` service bindings.

## Depends on

- **cloudflare-d1** — Provisions the Cloudflare D1 platform database for stage and prod
- **cloudflare-kv** — Provisions Cloudflare KV namespaces backing the api-edge idempotency replay store (stage and prod)
- **projects-worker** — Cloudflare Worker for the Projects runtime
- **events-worker** — Cloudflare Worker for the Events and Audit runtime
- **config-worker** — Cloudflare Worker for the Config read-only API surface
- **webhooks-worker** — Cloudflare Worker for webhook endpoint, subscription, and delivery-attempt management
- **billing-worker** — Cloudflare Worker for the Billing API surface (private, service-binding only)
- **integrations-worker** — Cloudflare Worker for the integrations bounded context — provider connections (GitHub App first), inbound delivery inbox, repo links, and the installation-token broker
- **identity-worker** — Cloudflare Worker for the Identity auth runtime
- **membership-worker** — Cloudflare Worker for the Membership org runtime
- **metering-worker** — Cloudflare Worker for the Metering API surface (usage recording, quota checks)
- **notifications-worker** — Cloudflare Worker for the Notifications bounded context
- **pages-worker** — Cloudflare Worker for pages and their documents — the page tree, the Yjs document with its one merge function, the block projection, trash, favorites and recents
- **meetings-worker** — Cloudflare Worker for meetings — a meeting is a page plus a kg_meetings row; access to a meeting is access to its page
- **sync-worker** — the live rooms (KC-2): `POST …/pages/{id}/room-ticket` (bearer, family `pages_room`, never replayed) and `GET …/pages/{id}/room?ticket=` (WebSocket upgrade; dispatched before the preflight, Origin checked against the app's, counted per client IP in `pages_room_socket`, handed to sync-worker whole and its 101 returned untouched, without CORS). `src/room-facade.ts`
- **policy-worker** — Cloudflare Worker for policy authorization decisions

## Depended on by

- (none)
