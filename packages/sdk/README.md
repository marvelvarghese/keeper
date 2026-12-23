# `@saas/sdk`

keeper TypeScript SDK — typed, dependency-free, runtime-agnostic client
for the keeper control plane API.

## Install (workspace)

This package is internal to the `keeper` monorepo. Add it as a
workspace dependency:

```jsonc
// package.json of a consumer (e.g. apps/web-console, packages/cli)
{
  "dependencies": {
    "@saas/sdk": "workspace:*"
  }
}
```

Then `pnpm install` from the repo root.

## Getting started

```ts
import { Keeper } from "@saas/sdk";

const client = new Keeper({
  baseUrl: "https://keeper-api-edge-prod.cookpool.workers.dev",
  auth: { kind: "bearer", token: process.env["KEEPER_TOKEN"]! },
});

const { organizations } = await client.organizations.list();
console.log(organizations);
```

## Idempotency

POST routes accept a caller-owned `Idempotency-Key`. The SDK does **not**
auto-generate one (Stripe parity — the key is opaque to the server and
caller-controlled):

```ts
import { randomUUID } from "node:crypto"; // or your own source

const { project } = await client.projects.create(
  "org_1",
  { name: "Web app" },
  { idempotencyKey: randomUUID() },
);
```

If the create call fails mid-flight, retry with the same key — the api-edge
replay store guarantees no double-create.

## Error handling

All non-2xx responses throw a typed subclass of `KeeperError`. Branch on
the class (or on `error.code`):

```ts
import {
  RateLimitError,
  ValidationError,
  Keeper,
} from "@saas/sdk";

try {
  await client.organizations.create({ name: "" });
} catch (err) {
  if (err instanceof ValidationError) {
    console.warn("invalid input", err.fields);
  } else if (err instanceof RateLimitError) {
    console.warn(`back off ${err.retryAfterSeconds}s, scope=${err.scope}`);
    console.warn("org window", err.orgWindow);
    console.warn("identity window", err.identityWindow);
  } else {
    throw err;
  }
}
```

The full hierarchy:

| Class                       | `code`                | Default status |
| --------------------------- | --------------------- | -------------- |
| `BadRequestError`           | `bad_request`         | 400            |
| `UnauthenticatedError`      | `unauthenticated`     | 401            |
| `ForbiddenError`            | `forbidden`           | 403            |
| `NotFoundError`             | `not_found`           | 404            |
| `UnsupportedError`          | `unsupported`         | 405 / 415      |
| `ConflictError`             | `conflict`            | 409            |
| `PreconditionFailedError`   | `precondition_failed` | 412            |
| `ValidationError`           | `validation_failed`   | 422            |
| `RateLimitError`            | `rate_limited`        | 429            |
| `InternalError`             | `internal_error`      | 500+           |
| `KeeperError` (base)   | _any_                 | _any_          |

Unknown error codes (forward-compatible — e.g. a future `quota_exceeded`)
decode to the base `KeeperError` carrying the raw envelope. Non-JSON 5xx
responses (gateway HTML, empty body) decode to `InternalError` with
`message: "HTTP <status>"`.

## Request options

Every method accepts a final `RequestOptions` argument:

| Field            | Type                       | Notes                                                   |
| ---------------- | -------------------------- | ------------------------------------------------------- |
| `idempotencyKey` | `string`                   | Sent as `Idempotency-Key`. Caller-owned. POST only.     |
| `signal`         | `AbortSignal`              | Forwarded to the underlying `fetch`.                    |
| `requestId`      | `string`                   | Sent as `x-request-id`. Auto-generated when omitted.    |
| `headers`        | `Record<string, string>`   | Per-request header overrides (last-write-wins).         |
| `keepalive`      | `boolean`                  | Forwarded to `fetch`: a last save on `pagehide` (≤64 KB). |

## Environment compatibility

The SDK is runtime-agnostic. The same source runs on:

| Runtime              | Status     | Notes                                                   |
| -------------------- | ---------- | ------------------------------------------------------- |
| Browsers (modern)    | ✅ Tier 1  | Uses `fetch`, `Headers`, `URL`, `crypto.randomUUID`.    |
| Node ≥ 20            | ✅ Tier 1  | Native `fetch` / Web Crypto on the global.              |
| Cloudflare Workers   | ✅ Tier 1  | No `node:*` imports; pure Web Platform.                 |
| Bun                  | ✅ Tier 1  | Native `fetch` + Web Crypto.                            |

A custom `fetch` implementation can be injected via `new Keeper({ fetch })`.
This is mostly useful for tests; production callers should rely on the platform
global.

## Resource surface

This is the pilot surface. Task 0099 will fan out the remaining resource
clients (memberships, api-keys, webhooks, metering, billing, events,
security-events, config, notifications) using the same pattern.
`securityEvents` goes back 12 months at most: older events are deleted.

```ts
client.organizations.list()
client.organizations.get(orgId)
client.organizations.create({ name }, { idempotencyKey })

client.projects.list(orgId)
client.projects.get(orgId, projectId)
client.projects.create(orgId, { name }, { idempotencyKey })
client.projects.archive(orgId, projectId)

client.pages.create(orgId, { title, parentId })
client.pages.list(orgId, { parent, limit, cursor })   // → { pages, nextCursor }
client.pages.get(orgId, pageId)                        // → { page, breadcrumb }
client.pages.update(orgId, pageId, { title, parentId, afterId })
client.pages.trash(orgId, pageId)
client.pages.restore(orgId, pageId)
client.pages.purge(orgId, pageId)
client.pages.listTrash(orgId, { limit, cursor })       // → { pages, nextCursor }
client.pages.getDoc(orgId, pageId)                     // → { state: Uint8Array, seq }
client.pages.saveDoc(orgId, pageId, { update, stateVector }) // → { seq, update: Uint8Array }
client.pages.pullDoc(orgId, pageId, stateVector)        // → { seq, update: Uint8Array }
client.pages.getBlocks(orgId, pageId)
client.pages.listFavorites(orgId)
client.pages.addFavorite(orgId, pageId)
client.pages.removeFavorite(orgId, pageId)
client.pages.listRecents(orgId, { limit })
```

### Page documents

A page's content is a Yjs document. `getDoc` and `saveDoc` take and return
`Uint8Array`s and do the base64 the wire needs; `getDocRaw` / `saveDocRaw`
keep the wire shape, and `bytesToBase64` / `base64ToBytes` are exported.

```ts
import * as Y from "yjs";
import { ConflictError, DocTooLargeError, PAGE_DOC_FRAGMENT } from "@saas/sdk";

const REMOTE = Symbol("remote");
const doc = new Y.Doc();
const { state } = await client.pages.getDoc(orgId, pageId);
Y.applyUpdate(doc, state, REMOTE);

// Everything written locally since the last successful save.
const pending: Uint8Array[] = [];
doc.on("update", (update, origin) => {
  if (origin !== REMOTE) pending.push(update);
});
// … the editor binds to doc.getXmlFragment(PAGE_DOC_FRAGMENT) …

async function save(): Promise<void> {
  const batch = pending.splice(0);
  try {
    const { update } = await client.pages.saveDoc(orgId, pageId, {
      update: Y.mergeUpdates(batch),          // what the server lacks
      stateVector: Y.encodeStateVector(doc),  // so it answers with what we lack
    });
    Y.applyUpdate(doc, update, REMOTE);       // one call saves and pulls
  } catch (err) {
    pending.unshift(...batch);                // nothing was lost: keep it
    if (err instanceof ConflictError) {
      // 409 conflict: others were writing. Call save() again.
    } else if (err instanceof DocTooLargeError) {
      // 413 doc_too_large (err.maxBytes): retrying cannot help.
    } else throw err;
  }
}
```

With nothing to save, `client.pages.pullDoc(orgId, pageId, Y.encodeStateVector(doc))`
fetches what others wrote (it is a save of an empty update, so it needs the
same permission and counts against the same rate limit: 240 a minute per
token). A caller that may only read polls `getDoc` instead.

A document save takes no `idempotencyKey`: merging the same Yjs update twice
changes nothing, and the edge ignores the header on that route.

All request / response types are re-exported from this package; consumers do
not need to import `@saas/contracts` directly.

## Telemetry

A first-class telemetry hook is **not** in this PR; the transport seam
(`Transport`) is left clean enough that wrapping it with span emission is a
non-breaking follow-up.

## Testing

```bash
pnpm --filter @saas/sdk typecheck
pnpm --filter @saas/sdk lint
pnpm --filter @saas/sdk test
```

## Constraints (carried from the PR)

- Zero runtime dependencies (other than the `@saas/contracts` workspace type
  re-exports).
- No lint-disable directives, ts-ignore / ts-expect-error escape hatches, or
  unsafe casts (Track A/B hazard ban).
- No `node:*` imports.
- No imports from `apps/**` or any worker source.

## See also

- `specs/core/contracts/api-guidelines.md` — error envelope, Idempotency-Key,
  rate-limit headers, request-id conventions.
- `specs/roadmap.md` — leg B4 (`packages/sdk` + `packages/cli`).
- `packages/contracts/src/errors.ts` — canonical `ERROR_CODES`.
