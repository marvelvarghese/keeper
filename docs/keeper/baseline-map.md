> Written against a sibling build named "notepool" and renamed; the structure is identical. Section 0 lists where the baseline constrains Keeper's design. Some facts changed since: SOLO_MODE is off (KP-2), identity-worker is internal (KP-8), migration 200 is taken.


# Keeper baseline map (cirrus `baseline-v29`) — for building `pages-worker`, `mcp-worker`, `sync-worker`, R2 and the app UI

Repo: `/Users/marvel/apps/sourceplane/keeper` · remote `marvelvarghese/keeper` · mapped at `main` = `84031d7` ("NP0: the spec (#3)") on 2026-12-10.
All paths are repo-relative unless absolute. "Composition" = the pinned stack `oci://ghcr.io/sourceplane/stack-tectonic:0.23.0`
(readable locally at `~/.orun/cache/compositions/3eb87ab494cc…/compositions/<type>/`). Things I could not verify are marked **(unverified)**.

## 0. Twelve facts that contradict or constrain `specs/epics/keeper-core/design.md`

1. **`SOLO_MODE` is ON everywhere** (api-edge, identity-worker, membership-worker vars in every env; console build default `"true"`). Members, invitations and API-key routes 404 at the edge; a second org is refused. Teams/guests/workspace switcher need it flipped off in 4 places (§7).
2. **CI does not run jest.** Every `tests/*` and `packages/*` component subscribes with `profile: quick-check`, which in the pinned composition is only install + `test -f package.json`. `preBuildCommand: turbo run test` is in the `verify` profile only. "The worker's test lane is green" proves nothing unless the new tests component uses `profile: verify` (§3, §11).
3. **Notifications are email-only.** `NotificationChannel = "email"` (`packages/contracts/src/notifications.ts`). There is no in-app inbox table, route or UI (§8).
4. **`createSqlExecutor` cannot bind a BLOB.** `toBindValue` JSON-stringifies every object, including `Uint8Array` (`packages/db/src/d1/sql.ts`). A Yjs `state blob` needs a change there, or base64 TEXT, or R2 (§4).
5. **The migration runner splits on top-level `;`** (`D1ApiAdapter.splitStatements`). `CREATE TRIGGER … BEGIN …; END;` cannot be applied. FTS5 itself is fine (probed OK in `node:sqlite`), FTS sync triggers are not (§4).
6. **Edge write limit is 60/min per bearer token and 300/min per org per route family**, enforced by a Durable Object before auth. Autosave through `POST …/doc` needs its own `RouteFamily` with higher caps (§2).
7. **A WebSocket cannot pass the edge as written.** `resolveActor` only reads `Authorization: Bearer`, and `applyCorsHeaders` / `mergeRateLimitHeaders` rebuild the `Response` (drops `webSocket`) (§2).
8. **Only api-edge is public.** Fleet workers set `"workers_dev": false` in stage/prod and have no routes; the custom domain is parked. `https://<domain>/mcp` does not exist yet; an MCP endpoint today means a path on api-edge (precedent: `/ingress/github/*`) or a second public worker (§2, §9).
9. **No R2 anywhere, and the brokered deploy token has no R2 permission** (composition comment). Workers with an R2 binding must set `skipResourceProvisioning: true`; the bucket needs a Terraform root and a token scope nobody has documented (§9).
10. **Baseline id/timestamp convention ≠ design.** Rows are UUID `TEXT` PKs exposed as `<prefix>_<32hex>`; timestamps are ISO-8601 `TEXT`. The copied pagination cursor validates exactly that (`ISO_TS_RE`, `UUID_RE`). Integer timestamps or non-UUID ids mean writing your own cursor (§1).
11. **Console is client-rendered and calls api-edge cross-origin with a bearer token from `localStorage`.** No server actions, no proxy route, no cookies. React is pinned to `19.0.0-rc-66855b96-20241106` with Next `15.0.3` — check BlockNote/Yjs peer ranges before adding them (§6).
12. **Work registration is imperative on this version.** `intent.yaml` has no `work:` section and neither the CI pin (v2.78.4) nor the local CLI (2.90.0) has `orun work`. Epics/tasks are minted by MCP or `orun task …`; a merged `epic.yaml` alone registers nothing (§10).

## 1. Anatomy of one small worker: `apps/projects-worker`

### Layout
```
apps/projects-worker/
  component.yaml  package.json  tsconfig.json  eslint.config.js
  wrangler.template.jsonc   (committed)      wiring.fixture.json (committed)
  wrangler.jsonc            (rendered, gitignored — listed per worker in root .gitignore)
  docs/overview.md  docs/architecture.md  docs/runbook.md   (referenced by component.yaml spec.docs)
  src/index.ts  env.ts  router.ts  http.ts  ids.ts  pagination.ts
  src/membership-client.ts  policy-client.ts  billing-client.ts
  src/handlers/{health,create-project,get-project,list-projects,archive-project,…}.ts
tests/projects-worker/   component.yaml package.json tsconfig.json eslint.config.js docs/ src/projects-worker.test.ts
```
`docs/*.md` say "Generated … (tooling/catalog/gen-component-docs.mjs)" but **that tool is not in this repo** — write the three pages by hand.

### `component.yaml` (every field)
- `metadata.name: projects-worker` (the orun identity; `dependsOn` and `--component` use it), `description`.
- `spec.type: cloudflare-worker-turbo` · `lifecycle: production` · `owner: platform` · `domain: starter-runtime` · `path: apps/projects-worker`.
- `spec.docs`: `overview: docs/overview.md`, `pages: [{path: docs/architecture.md, role: architecture}, {path: docs/runbook.md, role: runbook}]`.
- `spec.dependsOn`: peers bare (`- component: membership-worker`, `billing-worker`) = advisory; `policy-worker` and `cloudflare-d1` carry
  `mode: enforced` + `modeRules: [{mode: advisory, when: {triggerRef: github-pull-request}}]`.
- `spec.secretEnv`: `WIRING_CLOUDFLARE_D1_STAGE: "secret://ws_P02N2KWX/keeper/stage/WIRING_CLOUDFLARE_D1"` and `_PROD` likewise.
- `spec.subscribe.environments`: `dev → profile: verify`; `stage` and `prod` → `dependencyMode: advisory`, `profile: verify`, `profileRules: [{profile: deploy, when: {triggerRef: github-push-main}}]`.
- `spec.parameters`: `nodeVersion "22"`, `pnpmVersion "10.12.1"`, `workspaceDir ../..`, `appDir .`, `orgName/owner: sourceplane`, `repo: keeper`,
  `turboFilter "@saas/projects-worker"`, `wranglerConfig wrangler.jsonc`, `wranglerTemplate wrangler.template.jsonc`, `wiringComponents "cloudflare-d1"`,
  `wiringEnvs "stage,prod"`, `wiringFixture wiring.fixture.json`, `installCommand pnpm install --frozen-lockfile`,
  `buildCommand pnpm exec turbo run build --filter=@saas/projects-worker`, `typecheckCommand … typecheck --filter=…`,
  `dryRunCommand`/`deployCommand` (present but **the composition ignores them**: it runs `pnpm exec wrangler deploy [--dry-run] --config <wranglerConfig> --env <orun env>` itself),
  `preDeployCommand`, `migrationCommand`, `smokeCommand` (all `echo` no-ops here).
  Schema also allows `skipResourceProvisioning: bool` and `runtimeSecrets: "A,B"`; `additionalProperties: false` — no other parameter keys.
- `spec.labels` (`team`, `layer`, `surface`, `runtime`).
- Trailing `# orun: redeploy <phase> <stamp>` comment = a deploy trigger; changing any line of the file redeploys this one component.

**Lanes the profiles run** (composition `cloudflare-worker-turbo`):
- `verify` (PRs, and `dev` always): setup-node → setup-pnpm → install (once per lane) → verify-structure (template exists, no `"id": "<32hex>"`) → wire-fixture → build → typecheck → `wrangler deploy --dry-run --env <env>`.
- `deploy` (push to main, stage then prod): the same through typecheck, then wire-live → pre-deploy → migrate → `wrangler deploy --env <env>` (3 attempts) → secrets-live (`wrangler secret bulk` of `runtimeSecrets`) → smoke (10 attempts, ~4.5 min).
- **No lint and no unit tests** in either profile. Job timeout 30 m.

### `package.json`
`name: @saas/projects-worker`, `type: module`; scripts `dev: wrangler dev`, `build: wrangler deploy --dry-run --outdir dist`, `deploy: wrangler deploy`,
`typecheck: tsc --noEmit`, `lint: eslint src`, `wire:fixture: node ../../tooling/wire/render.mjs --template wrangler.template.jsonc --out wrangler.jsonc --map wiring.fixture.json`.
deps `@saas/contracts`, `@saas/db` (`workspace:*`); devDeps `@cloudflare/workers-types ^4.20250508.0`, `@saas/eslint-config`, `@saas/tsconfig`, `typescript ^5.8.3`, `wrangler ^4.14.4`.
`tsconfig.json` extends `../../tooling/tsconfig/worker.json`; `eslint.config.js` re-exports `../../tooling/eslint/index.js`.
`build` needs a `wrangler.jsonc`, so locally run `pnpm --filter @saas/<worker> wire:fixture` first.

### `wrangler.template.jsonc` and wiring
- Top: `"name": "keeper-projects-worker"`, `compatibility_date "2025-05-01"`, `compatibility_flags ["nodejs_compat"]`, `main "src/index.ts"`, `minify false`, `vars.ENVIRONMENT "local"`.
- `env.dev`: vars only. `env.stage` / `env.prod`: `"workers_dev": false`, `vars.ENVIRONMENT`, `d1_databases`, `services`. wrangler env blocks do not inherit bindings — repeat every binding in each env (api-edge repeats its `durable_objects` + `migrations` in all four places).
- Deployed name = `<name>-<env>` (`keeper-projects-worker-stage`). Service bindings name that: `{"binding":"POLICY_WORKER","service":"keeper-policy-worker-stage"}`.
- D1: `{"binding":"PLATFORM_DB","database_name":"keeper-stage","database_id":"@@wiring(cloudflare-d1/stage:d1_database_id)@@"}`.
  (`tests/config-worker` asserts `database_name === keeper-<env>` for config-worker; the real D1 name is `stg-keeper-stage`/`prod-keeper-prod` — only the id binds.)
- **Token grammar** (`tooling/wire/render.mjs`): `@@wiring(<component [a-z0-9-]+>/<env [a-z0-9-]+>:<key [a-zA-Z0-9_]+>)@@`; value must be a non-empty string or the render exits 1 listing every unresolved token.
- **Offline**: `--map wiring.fixture.json` = `{"cloudflare-d1/stage":{"d1_database_id":"000…01"},"cloudflare-d1/prod":{"d1_database_id":"000…03"}}`.
- **Live** (`wire-live` step): for each `wiringComponents × wiringEnvs` it reads env var `WIRING_<COMPONENT upper, - → _>_<ENV upper>` (hence the `secretEnv` names), writes `<component>__<env>.json`, renders with `--secrets-dir`. Empty var = hard fail with the `secret://…` line to add.
- The wiring documents are published by Terraform: `secretOutputs: "WIRING_CLOUDFLARE_D1=wiring"` on the infra component pushes `terraform output -raw wiring` (a `jsonencode({...})`) to the project/env rung after apply.
- Current keys: `cloudflare-d1` → `d1_database_id`, `d1_database_name`; `cloudflare-kv` → `api_edge_idempotency_kv_id`, `api_edge_idempotency_kv_title`.

### Entry, router, context
`src/index.ts`:
```ts
export default { async fetch(request: Request, env: Env): Promise<Response> { return route(request, env); } } satisfies ExportedHandler<Env>;
```
`src/env.ts`: every binding optional (`PLATFORM_DB?: D1Database; MEMBERSHIP_WORKER?: Fetcher; POLICY_WORKER?: Fetcher; …; ENVIRONMENT: string`); handlers 503 `internal_error` when one is missing.
`src/router.ts` — no framework: module-level regexes, `url.pathname.match`, an if-ladder per method, one outer `try/catch → errorResponse("internal_error", …, 500)`.
```ts
function resolveRequestId(request)  // x-request-id if /^[\w-]{1,128}$/ else generateRequestId() → "req_<24hex>"
function resolveActor(request): ActorContext | null {         // ActorContext = { subjectId, subjectType }
  const subjectId = request.headers.get("x-actor-subject-id"); const subjectType = request.headers.get("x-actor-subject-type"); … }
const ORG_PROJECTS_RE = /^\/v1\/organizations\/([^/]+)\/projects$/;
const orgUuid = parseOrgPublicId(orgPublicId);   // null → 404 not_found (never 400)
if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
return handleCreateProject(request, env, requestId, actor, orgUuid);
```
The worker trusts the `x-actor-*` headers completely (it is not publicly routable). Org context = the path segment only. `x-actor-email` is forwarded too.
`subjectId` is a **public** id (`usr_<hex>`, or a service principal's); `subjectType` ∈ `user | service_principal | workflow | system`.
Internal seams live under `/v1/internal/<context>/…` and are never routed by the edge.

### Envelope and errors (`src/http.ts`, identical in every worker)
```ts
successResponse(data, requestId, status = 200)  → { data, meta: { requestId, cursor: null } }
errorResponse(code, message, status, requestId, details?) → { error: { code, message, details: details ?? {}, requestId } }
notFound(requestId, path)            // 404 not_found "Route not found: <path>"
methodNotAllowed(requestId)          // 405 unsupported
validationError(requestId, fields)   // 422 validation_failed, details.fields: Record<string,string[]>
withTimings(response, requestId, route, timings)   // Server-Timing header + sampled console.log; createTimings() from @saas/contracts/timing
```
Codes: `ERROR_CODES` in `packages/contracts/src/errors.ts` — `bad_request unauthenticated forbidden not_found conflict rate_limited validation_failed precondition_failed unsupported internal_error`. `errorResponse` accepts any string, so `page_not_found` etc. type-check.
Convention: an authorization failure answers **404 `not_found`**, not 403 (resource hiding). A list response builds the envelope inline to set `meta.cursor`.

### D1 access
```ts
const executor = createSqlExecutor(env.PLATFORM_DB);          // @saas/db/d1
try { const repo = deps?.projectsRepo ?? createProjectsRepository(executor); … } finally { await executor.dispose(); }
```
Handlers take an optional last `deps` argument (`{ projectsRepo?, eventsRepo?, checkEntitlement? }`) — that is the whole test seam. Repositories live in `packages/db/src/<context>/{types,repository,index}.ts`, return `{ ok: true, value } | { ok: false, error: { kind: "not_found" | "conflict" | "internal" } }`, never throw. SQL details in §4.

### Pagination (`src/pagination.ts`, copied per worker)
`parsePageParams(url)` → `{ok:true, value:{limit, cursor}} | {ok:false, field, reason}`; `limit` default 50, max 100; `cursor` = `btoa(JSON.stringify({v:1,t:createdAtISO,i:uuid}))`; `encodeCursor(createdAt, id)`; `decodeCursor` rejects anything not `YYYY-MM-DDTHH:MM:SS.mmmZ` + canonical UUID.
Repo side: fetch `limit + 1`, `WHERE … AND (created_at, id) < ($3, $4) ORDER BY created_at DESC, id DESC LIMIT $2`, return `{ items, nextCursor: {createdAt, id} | null }`.

### Ids (`src/ids.ts` + `@saas/db/ids`)
Rows get `crypto.randomUUID()`. Public form = `<prefix>_` + UUID without dashes:
```ts
import { hexToUuid, uuidFromPublicId, uuidToHex, type Uuid } from "@saas/db/ids";
export function projectPublicId(uuid: string) { return `prj_${uuidToHex(uuid)}`; }
export function parseProjectPublicId(publicId: string): Uuid | null { return uuidFromPublicId(publicId, "prj"); }
```
`Uuid` is a branded string; repository inputs bound to id columns are typed `Uuid` (`asUuid()` throws on a non-UUID). Prefixes in use: `org_ prj_ env_ usr_ req_ sps_ses_`(session token).

### Authorization (who calls policy-worker)
Each resource worker does it itself, two service-binding calls per request:
```ts
const ctx = await fetchAuthorizationContext(env.MEMBERSHIP_WORKER, actor.subjectId, actor.subjectType, orgId /* UUID */, requestId);
//  POST http://membership-worker/v1/internal/membership/authorization-context  body {subject:{type,id}, orgId}
//  → { ok: true, memberships: MembershipFact[] } | { ok: false }        (src/membership-client.ts)
if (!ctx.ok) return errorResponse("not_found", "Not found", 404, requestId);
const decision = await authorizeViaPolicy(env.POLICY_WORKER, actor.subjectId, actor.subjectType, "project.read",
  { kind: "project", id: projectId, orgId, projectId }, ctx.memberships, requestId);
//  POST http://policy-worker/v1/internal/policy/authorize  → { allow: boolean }   (src/policy-client.ts; any failure = deny)
if (!decision.allow) return errorResponse("not_found", "Not found", 404, requestId);
```
List handlers run the context fetch and the DB read in `Promise.all`, then discard the rows on deny.
policy-worker is stateless (`apps/policy-worker`, committed `wrangler.jsonc`, no bindings) and evaluates `packages/policy-engine/src/index.ts`. An action not in `ALL_KNOWN_ACTIONS` is denied `unknown_action` — see §7 for adding `page.*`.

### Audit/events
Inside the write, through `@saas/db/events` (same D1):
```ts
result = await executor.transaction(async (tx) => {        // NOT atomic — see §4
  const created = await createProjectsRepository(tx).createProject({...});
  const ev = await createEventsRepository(tx).appendEventWithAudit({
    event: { id: crypto.randomUUID(), type: "project.created", version: 1, source: "projects-worker", occurredAt: now,
             actorType: actor.subjectType, actorId: actor.subjectId, orgId, projectId,
             subjectKind: "project", subjectId: projectId, subjectName: name, requestId,
             payload: { projectId: projectPublicId(projectId), orgId: orgPublicId(orgId), name, slug } },   // public ids only
    audit: { id: crypto.randomUUID(), category: "projects", description: `Created project "${name}"`, projectId } });
  if (!ev.ok) throw new Error("event_append_failed");
  return created; });
```
`appendEventWithAudit` itself is one atomic D1 `batch` (event row + audit row). Read side: `GET /v1/organizations/{org}/audit` (events-worker).

### Idempotency
None in the worker. The edge's `replayOrExecute` replays by `Idempotency-Key` (§2). The repo insert uses `ON CONFLICT (id) DO NOTHING RETURNING *` and maps unique violations to `conflict` → 409. notifications-worker has its own `(orgId, idempotencyKey)` uniqueness.

### Entitlement gate (optional pattern)
`src/billing-client.ts`: `checkBillingEntitlement(env.BILLING_WORKER, orgPublicId, "limit.projects", requestId)` → `POST http://billing-worker/v1/internal/billing/entitlements/check` with header `x-internal-caller: projects-worker`. Callers are allow-listed in `apps/billing-worker/src/router.ts` (`ALLOWED_INTERNAL_CALLERS`).

## 2. How api-edge exposes a worker

### Dispatch (`apps/api-edge/src/index.ts`)
`fetch`: `handlePreflight` → `/health` → `isSoloMode(env) && isSoloSuppressed(path, method)` → 404 → an if-ladder of `isXRoute(pathname)` / `handleXRoute(request, env, requestId, pathname)` (order: auth, audit, config, integrations-ingress, integrations, billing-webhook, webhooks, notifications, metering, billing, project, org) → `notFound` → `applyCorsHeaders(response, request, env)`.
Order matters: `org-facade`'s `ORG_ID_RE` only matches `/v1/organizations/{id}` exactly, so a new `/pages` prefix does not collide, but put the new branch before `isOrgRoute` anyway.

### A facade (`src/project-facade.ts`, ~100 lines — copy it)
```ts
const FORWARDED_HEADERS = ["content-type", "x-request-id", "traceparent", "idempotency-key"];
export function isProjectRoute(pathname: string): boolean { … }
export async function handleProjectRoute(request, env, requestId, pathname) {
  /* per-pattern method allow-list → 405 unsupported */
  return replayOrExecute(request, requestId, env, "project", async () => {
    if (!env.IDENTITY_WORKER || !env.PROJECTS_WORKER) return errorResponse("internal_error", "…unavailable", 503, requestId);
    const sessionResult = await resolveActor(request, env, requestId);      if ("error" in sessionResult) return sessionResult.error;
    headers.set("x-request-id", requestId); headers.set("x-actor-subject-id", sessionResult.subjectId);
    headers.set("x-actor-subject-type", sessionResult.subjectType); headers.set("x-actor-email", sessionResult.email);
    const target = new URL(pathname + url.search, "https://projects.internal");
    const init: RequestInit = { method: request.method, headers };  if (request.method === "POST") init.body = request.body;
    const downstream = await env.PROJECTS_WORKER!.fetch(target.toString(), init);
    return withEdgeTimings(new Response(downstream.body, { status: downstream.status, headers: downstream.headers }), requestId, "edge.project", timings);
  });
}
```
**Body forwarding is per method and per facade**: project-facade forwards a body only on `POST`; org/config/webhooks add `PATCH`; none forward `PUT` except notifications (re-serialised). A pages facade must forward POST, PATCH and PUT.
Headers reaching the worker: `x-request-id`, `x-actor-subject-id`, `x-actor-subject-type`, `x-actor-email`, plus `content-type`, `traceparent`, `idempotency-key`. `Authorization` is **not** forwarded (except by auth-facade).

### Auth at the edge (`src/resolve-actor.ts`, `src/actor-cache.ts`)
`resolveActor` requires `Authorization: Bearer <token>`, calls `GET https://identity.internal/v1/auth/resolve` on `IDENTITY_WORKER`, returns `{ subjectId, subjectType, email, orgId? }`. Successful resolutions are cached 30 s in `caches.default` keyed by SHA-256 of the token (revocation latency ≤ 30 s; logout evicts).
Tokens: user sessions `sps_ses_<32hex>.<secret>` (TTL 30 days, `SESSION_TTL_MS` in `apps/identity-worker/src/services/auth.ts`) and org API keys → `service_principal` actors (`apps/identity-worker/src/handlers/api-key-admin.ts`; the admin routes are Solo-suppressed).
Sign-in: `/v1/auth/login/start|complete` (email code), `/v1/auth/oauth/{github|google}/start|callback` (302s; token returned to the console in the URL fragment), `/v1/auth/session`, `/v1/auth/profile`, `/v1/auth/logout`.
Public, session-less precedents to copy: `src/billing-webhooks-facade.ts` (streams the raw body, sets `x-internal-caller: api-edge`) and `isIntegrationsIngressRoute` (`/ingress/github/setup`, `/ingress/github/webhook`).

### Rate limiting and idempotency (`src/rate-limit.ts`, `src/idempotency.ts`)
- `replayOrExecute(request, requestId, env, routeFamily, downstream)` runs `enforceRateLimit` first, then the idempotency replay.
- `type RouteFamily = "auth" | "org" | "project" | "config" | "webhooks" | "metering" | "billing" | "audit" | "notifications" | "integrations"`; `LIMITS: Record<RouteFamily, {identity, org}>`. Per 60 s window: every family identity 60 / org 300, except `auth` identity 10 / org 60 and `audit` identity 120 / org 600.
- Buckets: `org` keyed on the `/v1/organizations/{id}` segment; `identity` keyed on SHA-256 of the bearer token (else `anon:<family>:<CF-Connecting-IP>`).
- POST/PATCH/PUT/DELETE → `RATE_LIMITER_DO` (one DO per bucket key, in-memory token bucket) → fallback `IDEMPOTENCY_KV` (`rl:v1:` prefix) → fail open. GET → in-isolate map, no I/O. Denied = 429 `rate_limited` + `Retry-After`.
- Idempotency: unsafe method + valid `Idempotency-Key` → key `idem:v2:{sha256 of caller, method, address, key}` (KR-18) in `IDEMPOTENCY_KV` (24 h TTL) with a Cache-API L1; responses < 500 are stored whole (text as utf8, anything else base64). A malformed key on an unsafe method = 400 `validation_failed`. No key = straight through. Do not send a key on large document posts (each stored response is a KV write).
- Tests assert on `__rateLimitConfigForTest.project.*` — add a family, do not edit an existing one.

### Files to touch for `/v1/organizations/{org}/pages…` + `PAGES_WORKER`
1. `apps/api-edge/src/pages-facade.ts` — new (`isPagesRoute`, `handlePagesRoute`).
2. `apps/api-edge/src/index.ts` — import + one `else if` before `isOrgRoute`.
3. `apps/api-edge/src/env.ts` — `PAGES_WORKER?: Fetcher;`.
4. `apps/api-edge/src/rate-limit.ts` — add `"pages"` to `RouteFamily` and `LIMITS` (a `Record`, so the compiler forces it).
5. `apps/api-edge/wrangler.template.jsonc` — `{ "binding": "PAGES_WORKER", "service": "keeper-pages-worker-stage" }` in `env.stage.services`, `-prod` in `env.prod.services`.
6. `apps/api-edge/component.yaml` — `- component: pages-worker` under `dependsOn` (a jest test requires every service binding to be a declared edge, §3).
7. `apps/api-edge/src/cors.ts` — `ALLOWED_HEADERS` is `authorization, content-type, x-request-id, traceparent, idempotency-key`; `EXPOSED_HEADERS` is `x-request-id` only. Add any new request header (and `Upgrade` is irrelevant to CORS). Allowed origins: localhost/127.0.0.1 any port, the env's console workers.dev origin, `https://${CONSOLE_CUSTOM_DOMAIN}`.
8. `apps/api-edge/src/solo-mode.ts` — nothing for `/pages` (not suppressed); relevant only if page sharing reuses members/invitations.
9. `tests/api-edge/src/pages-facade.test.ts` — copy `project-facade.test.ts` (alias `@api-edge/<file>`).
10. `apps/api-edge/docs/{overview,architecture}.md` list bindings by hand; `apps/api-edge/scripts/verify-bindings.mjs` checks only identity/membership/projects (optional to extend; nothing in CI calls it).

**First-deploy ordering trap**: Cloudflare rejects a deploy whose service binding names a worker that does not exist (10143). api-edge's peer edges are advisory, and placeholders are only created by `policy-worker`'s `preDeployCommand` (`node ../../tooling/deploy/fleet-stubs.mjs --root ../..`), which runs only when policy-worker is in the plan. Either land `pages-worker` in an earlier merge than the edge binding, or make the new edge `mode: enforced` (with the PR `modeRules` override), or touch `apps/policy-worker/component.yaml` in the same merge (fleet-stubs reads `services[].service` from every `apps/*/wrangler{.template,}.jsonc`).

### Durable Objects and WebSockets today
- One DO exists: `RateLimiterDO` (`apps/api-edge/src/rate-limit-do.ts`), exported from `src/index.ts`, bound as `RATE_LIMITER_DO`, `migrations: [{ "tag": "v1", "new_sqlite_classes": ["RateLimiterDO"] }]`. No storage, plain `fetch`. No other worker has a DO; nothing uses WebSockets, hibernation, alarms, queues or R2.
- To pass an upgrade through the edge you must: (a) authenticate without an `Authorization` header (browsers cannot set it on `new WebSocket`) — `resolveActor`, `bearerToken` and `deriveIdentityKey` all read only that header; (b) return the downstream `Response` object untouched — do not go through `replayOrExecute`'s `mergeRateLimitHeaders` or `applyCorsHeaders` when status is 101, both do `new Response(response.body, {...})`; (c) forward `Upgrade`/`Sec-WebSocket-*` headers (the facades build a fresh `Headers`). A service-binding `fetch` does carry a WebSocket upgrade (Workers platform behaviour, not exercised in this repo).
- `fleet-stubs.mjs` only stubs `services` targets. A cross-script DO binding (`script_name`) to a worker that does not exist yet is not covered; keep the DO class inside `sync-worker` and reach it by service binding.

## 3. Registering a new worker so CI deploys it

**Discovery is by directory.** `intent.yaml` `discovery.roots: [apps/, infra/, packages/, tests/]`; any directory with a `component.yaml` is a component. There is **no list of components in `intent.yaml`** — no edit needed there for a worker. `intent.yaml` holds environments (`dev` verify-only; `stage`; `prod` with `promotion.dependsOn: stage`), triggers (`github-pull-request`, `github-push-main`, `local-development`), lanes (`mode: auto`, `maxLanes: 18`), the composition pin, and `execution.state.workspace: ws_P02N2KWX` (do not edit).
`pnpm-workspace.yaml` globs `apps/* packages/* tests/* tooling/*` — a new directory is a workspace package automatically; `pnpm-lock.yaml` must be regenerated (`pnpm install`) because every lane runs `--frozen-lockfile`.

**Every file that enumerates workers (edit each for `pages-worker`):**
| File | What |
|---|---|
| `.gitignore` | one line per rendered config: add `apps/pages-worker/wrangler.jsonc` (and mcp/sync) |
| `tests/config-worker/src/deployment-config.test.ts` | `D1_WORKER_TEMPLATES` array (placeholder/ID scan); also the generic "every wrangler service binding is a declared dependsOn edge" test over all `apps/*`, with `ACKNOWLEDGED_BINDING_CYCLES` |
| `apps/api-edge/wrangler.template.jsonc`, `component.yaml`, `src/env.ts` | the edge's binding list (§2) |
| `packages/contracts/src/notifications.ts` | `NOTIFICATIONS_INTERNAL_ACTOR_VALUES` — callers allowed to enqueue email (§8) |
| `apps/billing-worker/src/router.ts` | `ALLOWED_INTERNAL_CALLERS` — only if the worker checks entitlements |
| `packages/db/src/types.ts` | `BOUNDED_CONTEXTS` — add `"pages"` (§4) |
| `AGENTS.md`, `README.md`, `ai/context/operations.md` | prose says "twelve bounded-context Workers" and names them |
| `apps/*/docs/overview.md` "Depends on / Depended on by" | hand-maintained cross-references |
| `.orun/provenance.lock`, `.orun/component-tree.yaml` | local, gitignored (`**/.orun/`), generated — ignore |
Not enumerations (no edit): `tooling/deploy/fleet-stubs.mjs` (scans `apps/`), `tooling/wire/render.mjs`, `.github/workflows/ci.yml` (matrix comes from the plan), `turbo.json`.

**Deploy ordering** on main: `cloudflare-d1`/`cloudflare-kv` (terraform apply) → `policy-worker` (stubs) → everything with `mode: enforced` edges on them; stage converges before prod. `db-migrate` depends on `db` + `cloudflare-d1`; **only `notifications-worker` depends on `db-migrate`** — give `pages-worker` `- component: db-migrate` (enforced on main) or its first deploy can race its own tables. A push that touches no component files plans zero lanes and deploys nothing.
Seen on the owner's other baselines: `orun plan --changed` does not replan a worker when only a bundled package changed; touch the worker's `component.yaml` (the `# orun: redeploy` line) when you change `packages/policy-engine`, `packages/contracts` or `packages/db` and need the workers that bundle them redeployed **(behaviour on v2.78.4 unverified — read the plan job's output)**.

**`tests/<component>` directories** (jest unless noted): admin-worker, api-edge, billing-worker, config-worker, contracts, db, identity-worker, integrations-worker, membership-worker, metering-worker, notifications-client, notifications-worker, policy-engine, policy-worker, projects-worker, web-console-next, plus `events-worker` and `webhooks-worker` which have **no `component.yaml`** (never planned). Each test component: `type: turbo-package`, `domain: starter-tests`, subscribes **`dev` only with `profile: quick-check`**, parameters `nodeVersion "22"`, `buildCommand/typecheckCommand … --filter=./`, `preBuildCommand: pnpm exec turbo run test --filter=./`.
Composition `turbo-package`: `quick-check` = setup-node → setup-pnpm → install → verify-structure; `verify` (default) = … install → **pre-build** → verify-structure → build → typecheck. So as shipped, **no jest suite and no package typecheck runs in CI**. For a new `tests/pages-worker`, set `profile: verify` to make tests a real check.
In-package vitest: `packages/sdk`, `packages/cli`, `packages/webhook-verifier` (sdk and cli declare `preBuildCommand` too, also under quick-check).

**New worker checklist** — `apps/pages-worker/`: `component.yaml` (copy projects-worker; rename; `turboFilter "@saas/pages-worker"`; deps), `package.json` (`@saas/pages-worker`), `tsconfig.json`, `eslint.config.js`, `wrangler.template.jsonc` (`"name": "keeper-pages-worker"`), `wiring.fixture.json`, `docs/{overview,architecture,runbook}.md`, `src/…`; `tests/pages-worker/` (copy; alias `@pages-worker/*`); the table above; `pnpm install`.

## 4. Database

**Layout** `packages/db` (`@saas/db`, source-exported, no runtime deps):
`src/d1/` (`createSqlExecutor`, `executeBatch`, `createD1Adapter`, `translatePlaceholders`, `toBindValue`, `isUniqueViolation|isForeignKeyViolation|isCheckViolation`), `src/ids/`, `src/json.ts` (`parseJsonColumn`, `parseNullableJsonColumn`, `parseBooleanColumn`), `src/<context>/{types,repository,index}.ts` for identity, membership, events, projects, config, webhooks, metering, billing, notifications, support, integrations, `src/migrations/<dir>/up.sql`, `src/manifest.ts`, `src/types.ts`, `src/runner/{cli,runner,d1-api-adapter,secrets,types}.ts`.
Adding a context = `src/pages/{types,repository,index}.ts` + `"./pages": "./src/pages/index.ts"` in `package.json` `exports` (jest maps `@saas/db/(.*)` → `packages/db/src/$1/index.ts`, so it must be a directory with `index.ts`).

**Migrations** — one directory per migration, `up.sql` only (no down):
| # | dir | context |   | # | dir | context |
|---|---|---|---|---|---|---|
| 000 | `000_control` (id `000_control_baseline`) | control | | 100 | `100_metering_foundation` | metering |
| 010 | `010_identity_core` | identity | | 110 | `110_billing_foundation` | billing |
| 020 | `020_membership_core` | membership | | 120 | `120_notifications_core` | notifications |
| 030 | `030_events_audit_core` | events | | 130 | `130_webhook_secret_rotation_grace` | webhooks |
| 040 | `040_projects_core` | projects | | 140 | `140_support_action_records` | support |
| 050 | `050_identity_security_events` | identity | | 150 | `150_entitlement_decision_observations` | billing |
| 060 | `060_identity_api_keys` | identity | | 160 | `160_identity_user_last_org` | identity |
| 070 | `070_config_settings_flags` | config | | 170 | `170_membership_org_parent` | membership |
| 080 | `080_webhooks_core` | webhooks | | 180 | `180_integrations_foundation` | integrations |
| 090 | `090_webhooks_delivery` | webhooks | | 190 | `190_integrations_delivery_attribution` | integrations |
Numbers are global and sequential in tens, not ranged per context. **Free: 200–999.** Suggested: take `200_pages_core` upward for `pages`. Rules enforced by `tests/db/src/migrations.test.ts`: id matches `/^\d{3}_[a-z]+_[a-z][a-z0-9_]*$/`, ids unique and in ascending lexicographic order in the manifest, `context ∈ BOUNDED_CONTEXTS`, file exists, checksum matches, non-empty description.

**Manifest entry** (`packages/db/src/manifest.ts`, append in order):
```ts
{ id: "200_pages_core", context: "pages", path: "200_pages_core/up.sql",
  checksum: "<sha256 hex>", description: "Pages persistence foundation — …" },
```
and add `"pages"` to `BOUNDED_CONTEXTS` in `packages/db/src/types.ts`.
**Checksum** = SHA-256 of the file's raw bytes, hex (`createHash("sha256").update(readFileSync(path)).digest("hex")` in `runner.ts`). There is no script; run
`shasum -a 256 packages/db/src/migrations/200_pages_core/up.sql | cut -d' ' -f1`. Any later edit (even whitespace) breaks it; never edit an applied migration.

**How `infra/db-migrate` applies** (`type: db-migrate`, `path: packages/db/src/migrations`, subscribes stage+prod: `plan` on PRs, `apply` on push to main):
build `@saas/db` (`tsc` + `cp -r src/migrations dist/`), then `node ../../dist/runner/cli.js plan|apply --env <env>`.
- `plan` is offline: recomputes every checksum against the manifest and fails on mismatch (this is the one PR check that catches a bad checksum).
- `apply` uses `D1ApiAdapter` over `POST /accounts/{acct}/d1/database/{id}/query` with `CLOUDFLARE_D1_TOKEN`; database id from `WIRING_CLOUDFLARE_D1`. Ledger `_migrations_applied(id, context, checksum, applied_at, applied_by)`, row-lock `_migrations_lock` (stale after 15 min). A checksum mismatch on an applied id aborts.
- Statements are split on top-level `;` (string literals and `--` comments respected, `/* */` and `BEGIN…END` not) and sent one at a time, **no transaction**: a failure leaves earlier statements applied and the migration is retried whole. So every statement must be idempotent: `CREATE TABLE IF NOT EXISTS`, `CREATE [UNIQUE] INDEX IF NOT EXISTS`. `ALTER TABLE … ADD COLUMN` is tolerated only because the ledger prevents a rerun (test accepts `duplicate column name`).
- `tests/db/src/sqlite-schema.test.ts` applies every `up.sql` through the same splitter to a real `node:sqlite` database (needs Node ≥ 22.5), twice.
- The component only replans when files under `packages/db/src/migrations/` change; `manifest.ts` is under the `db` component.

**SQL conventions**
- Table names carry the context prefix (`projects_projects`, `membership_organizations`); no cross-context FKs ("opaque reference"); every query scopes by `org_id`. `np_` is a new prefix — nothing enforces prefixes mechanically.
- Columns: `id TEXT PRIMARY KEY` (UUID), timestamps `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))`, booleans `INTEGER` 0/1, JSON as `TEXT`, enums as `TEXT … CHECK (x IN (…))`.
- Placeholders are numbered Postgres-style `$1…$n` (reusable, any order); `translatePlaceholders` rewrites to `?`. `toBindValue`: `undefined→null`, `Date→ISO`, `boolean→0/1`, `bigint→Number`, **any other object → `JSON.stringify`**.
- `executor.execute<T>(sql, params)` → `{ rows, rowCount }` where `rowCount === rows.length` (use `RETURNING` to observe writes; `meta.changes` is not exposed).
- **Atomic multi-statement write** = `executeBatch(executor, [{ text, params }, …])` → D1 `batch()`, statements fixed up front, all-or-nothing.
- `executor.transaction(fn)` is **not** a transaction: it runs `fn` with the same executor, no rollback. Existing handlers use it and accept the gap.
- No query builder, no ORM, no generated types. Row mappers are hand-written `mapX(row)`.

## 5. `packages/contracts` and `packages/sdk`

**contracts** (`@saas/contracts`, source-exported, types + a few constants, no deps): one file per resource in `src/`, a subpath export per file in `package.json` (`"./projects": "./src/projects.ts"`) **and** `export * from "./projects.js"` in `src/index.ts`. Naming: wire shapes `Public<Thing>` with string ids/ISO dates; `Create<Thing>Request`, `Create<Thing>Response = { thing }`, `Get<Thing>Response = { thing }`, `List<Things>Response = { things }`, `Archive…Response`. Response types describe the `data` payload, not the envelope. Relative imports end in `.js`.
For pages: `src/pages.ts`, add `"./pages"` to exports, add the `export *`. Nothing is generated; `tests/contracts` holds shape tests.
Related constants you will touch: `ORGANIZATION_ACTIONS` (`src/policy.ts`), `NOTIFICATIONS_INTERNAL_ACTOR_VALUES` and `NotificationCategory` (`src/notifications.ts`), `ERROR_CODES` (`src/errors.ts`).

**sdk** (`@saas/sdk`, exports `.` and `./errors`; dep `@saas/contracts`; vitest in `src/__tests__/`): one class per resource taking the transport:
```ts
export class ProjectsClient {
  constructor(private readonly transport: Transport) {}
  list(orgId: string, opts: RequestOptions = {}): Promise<ListProjectsResponse> {
    return this.transport.request<ListProjectsResponse>({ method: "GET", path: `/v1/organizations/${encodeURIComponent(orgId)}/projects` }, opts); }
  create(orgId: string, body: CreateProjectRequest, opts: RequestOptions = {}) { … { method: "POST", path, body } … }
}
```
`transport.request<T>({ method, path, query?, body? }, { idempotencyKey?, signal? })` returns `data`; `transport.requestWithEnvelope<T>` returns `{ data, meta: { requestId, cursor } }` for pagination. Bodies are `JSON.stringify`'d — **there is no binary/stream body path**; a Yjs update goes as base64 in JSON or needs a transport addition. Errors throw `KeeperError` subclasses (`BadRequestError`, `UnauthenticatedError`, `NotFoundError`, `ConflictError`, `ValidationError`, …) with `code`, `status`, `details`, `requestId`.
Register in `src/index.ts` in four places: import, `readonly pages: PagesClient;` on `class Keeper`, `this.pages = new PagesClient(this.transport)` in the constructor, and the re-export. `packages/cli` (`@saas/cli`, vitest) is a separate consumer — optional.
**Console consumption**: `apps/web-console-next` depends on both (`workspace:*`), `next.config.mjs` has `transpilePackages: ["@saas/sdk"]` + an extension alias `.js → .ts/.tsx`; the client is `createClient(target, token)` in `src/lib/api.ts`, reached as `useSession().client`.

## 6. `apps/web-console-next`

**Stack**: Next `15.0.3` App Router, React `19.0.0-rc-66855b96-20241106` (types via `npm:types-react@19.0.0-rc.1`), `@opennextjs/cloudflare 1.0.4` (+ `@opennextjs/aws 3.6.2`), TanStack Query `^5.62.7`, Tailwind `^3.4.14` (class dark mode), Radix primitives (dialog, dropdown-menu, label, select, slot, tabs, toast, tooltip), `class-variance-authority`, `clsx`, `tailwind-merge`, `cmdk`, `lucide-react`, `next-themes`, `react-hook-form` + `zod`. No state library, no CSS modules.

**Route tree** (`src/app`):
```
layout.tsx (server; dynamic = "force-dynamic")  providers.tsx  page.tsx (client redirect)  error.tsx  global-error.tsx  not-found.tsx
login/  auth/callback/  onboarding/  demo/  manifest.webmanifest/route.ts
(app)/layout.tsx  (app)/error.tsx                      ← the authenticated shell
(app)/account/  (app)/account/security/
(app)/orgs/  (app)/orgs/new/
(app)/orgs/[orgSlug]/page.tsx                          ← redirects to settings (Solo) or projects
(app)/orgs/[orgSlug]/{api-keys,audit,billing,config,invitations,members,usage,webhooks}/      (legacy top-level copies)
(app)/orgs/[orgSlug]/projects/…                        ← layout.tsx redirects away under Solo
(app)/orgs/[orgSlug]/settings/layout.tsx + {page, api-keys, audit, billing[/change-plan], config, integrations, invitations, members, notifications, webhooks[/[endpointId]]}
```
**Org in the URL**: `/orgs/[orgSlug]/…` by slug. `useOrgBySlug(slug)` (`src/lib/use-org.ts`) resolves it from the shared `qk.orgs()` query; pages wrap content in `<OrgScope slug>{(org) => …}</OrgScope>` (`src/components/shell/org-scope.tsx`), which gives `{ id: "org_<hex>", name, slug }` and renders breadcrumbs. API calls use `org.id`. Last org is remembered (`src/lib/last-org.ts`, server-side `lastOrgSlug` on the profile). The design's `/[org]/[pageId]` at the root would sit beside static `login`, `auth`, `onboarding`, `demo`, `orgs`, `account`.

**Auth/session** (`src/lib/session.tsx`): bearer token in `localStorage` under `${storagePrefix}.token` (`keeper.next.token`), read synchronously in the provider's initializer; `useSession()` → `{ client, target, token, setToken, setTarget, … }`. `useRequireAuth()` (`src/lib/use-async.ts`) redirects to `/login` when there is no token; `(app)/layout.tsx` renders the frame immediately and mounts children only when `ready`. `OnboardingGate` sends a user with zero orgs to `/onboarding`. OAuth returns the token in the URL fragment to `/auth/callback`. Nothing authenticates on the server; SSR renders no user data.

**Data fetching**: client-only, straight to api-edge. API base = `https://${apiWorkerPrefix}-${env}.${workersDevSubdomain}.workers.dev` (`apiEdgeWorkersDevUrl` in `src/lib/app-config.ts`); the environment comes from `CONSOLE_DEPLOY_ENV` or the `-stage`/`-prod` suffix of the request host. Pattern:
```ts
const { client } = useSession();
const projects = useApiQuery(qk.projects(org.id), () => wrap(async () => (await client.projects.list(org.id)).projects));
// → { data, loading, error: {code, message} | null, reload }           src/lib/query.ts, keys in src/lib/query-keys.ts
```
`wrap()` (`src/lib/api.ts`) turns SDK throws into `ApiResult<T>`. Query defaults: `staleTime 30 s`, `gcTime 5 min`, no focus refetch, `retry: 1`; the cache is cleared when the token changes. Mutations call `client.*` directly then `reload()` / `invalidateQueries`. Add keys to `qk`.

**Styling/UI kit**: `src/styles/globals.css` defines HSL tokens (`--background --foreground --card --popover --primary --secondary --muted --accent --destructive --warning --success --border --input --ring --radius`, light on `:root`, dark on `.dark`; fonts `--font-sans: Inter`, `--font-mono: JetBrains Mono`); `tailwind.config.mjs` maps them (`bg-background`, `text-muted-foreground`, `border`, `rounded-lg`…), `content: ["./src/**/*.{ts,tsx}"]`. Default theme is dark (`NextThemesProvider attribute="class" defaultTheme="dark" enableSystem={false}`). Components in `src/components/ui/` (shadcn-style, local): badge, button, card, checkbox, command, confirm-dialog, copy-button, dialog, dropdown-menu, empty-state, input, label, select, sheet, skeleton, switch, table, tabs, toast, tooltip, zod-form. `cn()` in `src/lib/cn.ts`.

**Shell files to change for an app sidebar**
- `src/app/(app)/layout.tsx` — frame: `<Sidebar/>` + `<Topbar/>` + `<main className="mx-auto w-full max-w-7xl flex-1 px-4 … pt-6 md:px-8">` + `<BottomTabs/>`. The padded, max-width `main` is wrong for an editor; a sibling route group with its own layout avoids touching settings.
- `src/components/shell/sidebar.tsx` — `Sidebar` (w-60, sticky, `hidden md:flex`), `NavContent` (swaps to `SettingsNavContent` under `/orgs/{slug}/settings`), `ProductNav`, `ICONS` map (add any new lucide icon name here).
- `src/components/shell/nav-items.ts` — pure model `buildNavSections({orgSlug, projectSlug}, soloMode)`; under Solo the only link is Settings. `isLinkActive`.
- `src/components/shell/settings-nav.ts` (`buildSettingsNav`, `SOLO_SUPPRESSED_PATHS`), `bottom-tabs.tsx`, `mobile-nav.tsx`, `topbar.tsx`, `breadcrumbs.ts`, `command-registry.ts` + `command-palette.tsx` (cmd-K), `sidebar-org-switcher.tsx`, `sidebar-find.tsx`, `sidebar-account.tsx`.
- `src/lib/solo-mode.ts` — `orgHomePath(orgSlug)` is "this org's home" for every redirect (`/settings` under Solo); point it at the app. `src/app/(app)/orgs/[orgSlug]/page.tsx` and `src/lib/last-org.ts` follow it.
- Pure models are unit-tested with exact expectations: `tests/web-console-next/src/{nav-items,settings-nav,breadcrumbs,command-registry,last-org,query-keys,app-config}.test.ts` — update with the model.

**Tests**: `tests/web-console-next` (jest + ts-jest ESM, no DOM/RTL): only dependency-free `.ts` logic imported via `@/…` or `@web-console-next/…`. Keep editor logic in plain `.ts` files to make it testable there. Console `lint` uses `eslint.config.mjs`.

**Build and deploy**: component type `cloudflare-workers-assets-turbo`, `lane: isolated`, worker `keeper-web-console-next-<env>`, `wrangler.jsonc` committed (`main: .open-next/worker.js`, `assets.directory: .open-next/assets`, `vars` = product identity read per request). `package.json` build = `next build && opennextjs-cloudflare build --skipBuild --skipWranglerConfigCheck`; `next.config.mjs` has `output: "standalone"`, `outputFileTracingRoot` = repo root. `open-next.config.ts` = `defineCloudflareConfig({})` (no R2/KV cache). Deploy smoke greps the SSR'd `/` for the literal **`keeper Console`** (`consoleTitle()` = `${productName} Console`) and api-edge `/health` for `ok` — changing the title breaks the smoke.

**The prebuilt console pin** (`console-artifact.pin.json`, `scripts/console-artifact.mjs`): the component's `buildCommand` is `node scripts/console-artifact.mjs build`. The pin records `{ url, sha256, sourceHash }` of a tarball the baseline published (`cirrus-baseline` release `console-artifacts`). `build` recomputes `sourceHash` = SHA-256 over path+content of `apps/web-console-next`, `packages/`, `tooling/tsconfig`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `turbo.json` (skipping `node_modules .next .open-next dist .turbo .wrangler coverage`, the pin itself, `*.tsbuildinfo`, `next-env.d.ts`), first 32 hex:
- equal to the pin → download, verify sha256, unpack `.open-next/`, no build;
- different → prints "sources changed since the pin … building from source" and runs `pnpm exec turbo run build --filter=@saas/web-console-next`.
Today the tree hashes to `549ed579c8f3268008197b960c220d94` = the pin, so every deploy so far used the artifact. **Any change to console source, to anything under `packages/`, or to the lockfile switches to a source build automatically; nothing has to be edited or deleted** (AGENTS.md: do not hand-edit the pin). Consequences: the first source build of this repo's console in CI has never run (cold Next build, "4–5 minutes" per the script header); the artifact was built from the baseline's tree, while a source build inlines this repo's `next.config.mjs` values (`NEXT_PUBLIC_SOLO_MODE` defaults to `"true"`). The console deploys only when its component is in the plan — with `plan --changed`, when files under `apps/web-console-next/` change (a `packages/`-only change alters the hash but is not expected to plan the console).

## 7. Tenancy and membership

**Switch**: `SOLO_MODE` ("M0 / Solo profile"; comments cite `specs/profiles/solo-m0.md`, which is not in this repo). Set to `"true"` in:
| Where | Effect |
|---|---|
| `apps/api-edge/wrangler.template.jsonc` (top, dev, stage, prod) → `src/solo-mode.ts` `isSoloSuppressed` | 404 for all of: projects/environments, metering (`/usage`, `/quotas`), webhooks, integrations + ingress, `/members[/id]`, `/invitations[/id]`, `/api-keys[/id]`. Kept: auth, billing, config, notifications prefs, audit, `GET/POST /v1/organizations`, `GET /v1/organizations/{id}` |
| `apps/identity-worker/wrangler.template.jsonc` → `src/solo-mode.ts` `ensurePersonalOrg` | after login, best-effort create one org named after the user, slug `personal-<userid>`, caller becomes `owner` |
| `apps/membership-worker/wrangler.template.jsonc` → `src/solo-mode.ts` + create-organization gate | a second org is refused |
| `apps/web-console-next/next.config.mjs` `NEXT_PUBLIC_SOLO_MODE ?? "true"` (build-time inline) → `src/lib/solo-mode.ts` `SOLO_MODE`, `TENANT_NOUN`, `orgHomePath` | org switcher hidden, nav reduced to Settings, org reads as "Account", members/invitations/api-keys/webhooks/integrations hidden |
Off = set each to `"false"` (anything but the exact string `"true"`). The three worker vars "must match". Tests exist for both states (`tests/api-edge/src/solo-mode.test.ts`, `tests/identity-worker/src/solo-mode.test.ts`, `tests/membership-worker/src/org-creation-gate.test.ts`).

**Model** (`packages/db/src/migrations/020_membership_core`, `170_membership_org_parent`; `apps/membership-worker`): `membership_organizations`, `membership_organization_members`, `membership_organization_invitations`, `membership_role_assignments` (scope `organization` or `project` with `scope_ref`). Org public id `org_<hex>`, plus a unique slug.
Routes (all via org-facade): `POST|GET /v1/organizations`, `GET /v1/organizations/{org}`, `GET …/members`, `PATCH|DELETE …/members/{id}`, `POST|GET …/invitations`, `DELETE …/invitations/{id}`, `POST …/invitations/accept` (body `{ token }`). Invitations: email + role, 7-day expiry, emailed via notifications-worker unless `DEBUG_DELIVERY` is `"true"` (then the raw token comes back in `delivery`); gated by entitlement `limit.members`.
**Roles** (`packages/contracts/src/tenancy.ts`): org `owner | admin | builder | viewer | billing_admin`; project `project_admin | project_builder | project_viewer`. There is no rank number — permissions are explicit lists per role in `packages/policy-engine/src/index.ts` (`ORG_ROLE_PERMISSIONS`, `PROJECT_ROLE_PERMISSIONS`).

**"Is this user a member of org X with role ≥ Y" from a worker**: call `fetchAuthorizationContext` (§1). `memberships` is `MembershipFact[]` = `{ kind: "role_assignment", role, scope: { kind: "organization" | "project", orgId, projectId? } }`; empty array = not a member. Then either
- ask policy-worker for a named action (baseline way), or
- compare `role` yourself for the org-scoped fact.
To add `page.*` actions: add the strings to `ALL_KNOWN_ACTIONS` and to each role's list in `packages/policy-engine/src/index.ts`, optionally to `ORGANIZATION_ACTIONS` in `packages/contracts/src/policy.ts`; update the exact-list assertions for `viewer` and `billing_admin` in `tests/policy-engine/src/policy-engine.test.ts` (~lines 692–730); redeploy policy-worker (it bundles the engine — touch `apps/policy-worker/component.yaml`). `PolicyResource` is `{ kind, id?, orgId, projectId?, environmentId? }`; the engine has no per-resource grants, so NP5 page grants are pages-worker's own logic.
The internal endpoint takes the org **UUID** (`asUuid` throws → 500 on a public id) and the subject's **public** id.

## 8. Notifications, events, webhooks

**Email notification** — `packages/notifications-client` (`@saas/notifications-client`):
```ts
import { enqueueNotification, buildIdempotencyKey } from "@saas/notifications-client";
await enqueueNotification(env /* { NOTIFICATIONS_WORKER?: Fetcher } */,
  { internalActor: "pages-worker", actorSubjectType: actor.subjectType, actorSubjectId: actor.subjectId, requestId },
  { orgId: orgUuid, category: "product", templateKey: "page.mentioned", templateData: { … flat string|number|boolean|null … },
    recipient: { channel: "email", address: email.toLowerCase() }, idempotencyKey: buildIdempotencyKey("page.mentioned", commentPublicId) });
```
Never throws; returns `{ ok: true, notificationId } | { ok: false, reason: "no_binding" | "non_2xx" | "network_error" | "bad_response" }`. Posts `https://notifications.internal/v1/notifications` with `x-internal-actor`. Example call: `apps/membership-worker/src/handlers/create-invitation.ts` (~l.280).
To use it from a new worker: bind `NOTIFICATIONS_WORKER` (+ `dependsOn`), add the worker name to `NOTIFICATIONS_INTERNAL_ACTOR_VALUES` (`packages/contracts/src/notifications.ts`), add a renderer to `TEMPLATES` in `apps/notifications-worker/src/templates/index.ts` (only `auth.magic_link`, `invitation.created`, `invitation.accepted` exist; an unknown key fails the send), and redeploy notifications-worker. Categories: `invitation | billing | security | support | product`. Providers: `local-debug` and `cloudflare-email` (`apps/notifications-worker/src/providers/`); `EMAIL_FROM_ADDRESS` is `no-reply@mail.keeper.example.com`, so real mail does not deliver until a domain is set. Per-user preferences: `GET|PUT /v1/notifications/preferences`.
**In-app**: nothing exists. An inbox is new tables + routes + UI.

**Audit event** — `createEventsRepository(executor).appendEventWithAudit({ event, audit })` from `@saas/db/events` (§1 excerpt). Writes `events_event_log` + `events_audit_entries` atomically. No HTTP hop, no events-worker call; the worker needs only `PLATFORM_DB`. `event.type` is free-form (`<noun>.<verb>`), `source` = worker name, payload must use public ids and no secrets. Read API: `GET /v1/organizations/{org}/audit` (filters `actorId actorType subjectKind subjectId eventType from to category`, cursor) → events-worker; console page `settings/audit`.

**Outbound webhooks** — no call at all: `apps/webhooks-worker` has a cron (`"crons": ["* * * * *"]`) whose `scheduled` handler runs `dispatchNewEvents` (polls `events_event_log` per org, ≤ 50 events/org/tick, matches the `eventType` of rows in `webhooks_webhook_subscriptions` — a free string ≤ 255) then `retryFailedDeliveries` (5 tries, 30 s × 4ⁿ backoff, HMAC-SHA256 `sha256=` signature over `${timestamp}.${body}`, auto-disable after 5 terminal failures). Any event you append is deliverable. Under Solo the webhook management routes are 404, so nobody can subscribe.
Other crons: integrations-worker every minute, metering-worker hourly at :05 (comment in `apps/integrations-worker/src/index.ts`: the account is at its 5-cron limit — a new cron trigger may be refused).

## 9. Infra

`infra/terraform/` roots (each = `component.yaml` `type: terraform` + `terraform/{main,outputs,variables,backend,adopt}.tf`, provider `cloudflare ~> 4.30`, `backend "http" {}` — state in Orun Cloud, Terraform 1.15.3):
| Root | Resource | Token | Publishes |
|---|---|---|---|
| `cloudflare-d1` | `cloudflare_d1_database.platform`, name `${namespacePrefix}${repo}-${environment}` | `CLOUDFLARE_D1_TOKEN` (`d1-edit`) | `WIRING_CLOUDFLARE_D1` = `{d1_database_id, d1_database_name}` |
| `cloudflare-kv` | `cloudflare_workers_kv_namespace.api_edge_idempotency`, title `${namespacePrefix}${repo}-api-edge-idempotency-${environment}` | `CLOUDFLARE_API_TOKEN` (`workers-deploy`) | `WIRING_CLOUDFLARE_KV` = `{api_edge_idempotency_kv_id, …_title}` |
| `cloudflare-domain` | custom domain for the console; **parked** (`subscribe.environments: []`, placeholder `keeper.example.com`) | — | — |
Both live roots subscribe stage + prod: `profile: plan-only` on PRs, `apply` on push to main; not `dev`. `adopt.tf` imports an existing same-named resource instead of failing on a duplicate. `infra/db-migrate` is §4.

**Adding a resource and wiring its id** (pattern, from the two live roots):
1. Another KV namespace: add a `cloudflare_workers_kv_namespace` to `infra/terraform/cloudflare-kv/terraform/main.tf` (its README says new KV goes there), add a key to the `wiring` output, add the matching `adopt` block if a rerun could collide. Consumers add `cloudflare-kv` to `wiringComponents`, `WIRING_CLOUDFLARE_KV_STAGE/PROD` to `secretEnv`, the key to `wiring.fixture.json`, a `kv_namespaces` entry with `"id": "@@wiring(cloudflare-kv/stage:<key>)@@"`, and an enforced `dependsOn`.
2. R2 bucket: new root `infra/terraform/cloudflare-r2/` copied from `cloudflare-kv` (`metadata.name: cloudflare-r2`, `stackName`, `secretOutputs: "WIRING_CLOUDFLARE_R2=wiring"`, `secretEnv` for token + `CLOUDFLARE_ACCOUNT_ID` + `TF_VAR_cloudflare_account_id`), resource `cloudflare_r2_bucket` (provider v4), `output "wiring" { value = jsonencode({ files_bucket_name = … }) }`. Worker side: `"r2_buckets": [{ "binding": "FILES", "bucket_name": "@@wiring(cloudflare-r2/stage:files_bucket_name)@@" }]` per env, `wiringComponents: "cloudflare-d1,cloudflare-r2"`, `WIRING_CLOUDFLARE_R2_STAGE/PROD`, fixture entries `cloudflare-r2/stage|prod`, enforced `dependsOn: cloudflare-r2`, and **`skipResourceProvisioning: true`** (composition: wrangler's provisioning "reads every R2 bucket binding over the API … the brokered workers-deploy token has none"). A bucket name is not a 32-hex id, so the "no committed ids" guards do not object to a literal name either, but names are account-unique — brand them as the other roots do.
3. **Token**: the docs name only three brokered pointers — `CLOUDFLARE_API_TOKEN` (`workers-deploy`: deploys Workers, applies KV), `CLOUDFLARE_D1_TOKEN` (`d1-edit`: D1 database + migrations; "the deploy token deliberately cannot reach it"), `CLOUDFLARE_ACCOUNT_ID` (`account-id`, not a credential). No R2 scope/template is mentioned anywhere in the repo; whether the workspace's Cloudflare connection offers one is an owner question (`orun integrations …`) **(unverified)**. Durable Objects need no extra scope (api-edge already deploys one with `workers-deploy`).
4. Signed R2 URLs (S3 presign) need an R2 access key pair as runtime secrets: declare them under `spec.optionalSecretEnv` (`KEY: "secret://ws_P02N2KWX/keeper/{{ .environment }}/KEY"`) and name them in `parameters.runtimeSecrets: "A,B"`; `secrets-live` pushes whichever are seeded (`orun secrets set <KEY> --org ws_P02N2KWX --env <env>`). Alternative needing no key: stream uploads/downloads through the worker's R2 binding.
Runtime secret precedents: identity (`GITHUB_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_CLIENT_SECRET, OAUTH_STATE_SECRET`), billing (`POLAR_*`), config/webhooks/integrations (`SECRET_ENCRYPTION_KEY`; config-worker generates it in `preDeployCommand` if absent).
Public URLs: `https://keeper-api-edge-{stage,prod}.cookpool.workers.dev`, `https://keeper-web-console-next-{stage,prod}.cookpool.workers.dev`. `workers_dev` is left on (default) only for api-edge, identity-worker and the console.

## 10. CI

One workflow: `.github/workflows/ci.yml` (`name: CI`). No other workflow, no PR template, no CODEOWNERS, no `.github` files beyond it.
- **Triggers**: `push` to `main`, every `pull_request`, `workflow_dispatch` (inputs `component`, `environment` dev|stage|prod, `deploy_id`; main only; plans under the push-to-main trigger, not `--changed`).
- **`plan` job**: `actions/checkout@v6` (`fetch-depth: 0`) → `sourceplane/orun-action@v1.2.0` with **`version: v2.78.4`** (twice in the file; `ai/context/operations.md` says the pin must stay ≥ v2.56.2) → `orun plan --from-ci github --event-file "$GITHUB_EVENT_PATH" --intent intent.yaml --output plan.json --changed` → matrix of lanes → uploads `orun-plan`.
- **`run` job** (matrix `max-parallel: 19`, `fail-fast: false`, pnpm store cache keyed on the lockfile): `orun run --plan plan.json --runner github-actions --remote-state --lane <lane> --exec-id <run_id> [--retry on re-run attempts]`. Skipped when the plan is empty and on PRs whose head branch starts with `orun/BASE-` (bootstrap phases).
- **On a PR**: changed components run their non-mutating profiles — workers `verify` in dev/stage/prod (build, typecheck, wrangler dry-run), console `verify` (full build + dry-run), terraform `plan-only` against the live account, db-migrate `plan` (offline checksum check), packages/tests `quick-check`. PR lanes do resolve secrets (OIDC; fork PRs cannot).
- **On main**: the same plan with `deploy`/`apply` profiles for stage, then prod. `dev` never deploys. Concurrency: PR runs cancel superseded ones; main's runs, manual ones included, wait for each other in one queue and none is cancelled (KR-26). Failed lanes: `gh run rerun --failed` resumes the same execution.
- **Required checks / branch protection**: not readable from the repo; ci.yml only notes each orun job posts its own check run so "branch protection sees the same names". `gh` in this shell is not authenticated to the repo **(unverified)**.
- **Durations stated in the repo**: worker deploy ~3 min each on a 4-vCPU runner, the fleet's convergence 10–13 min (`intent.yaml`); console cold build 4–5 min (`console-artifact.mjs`); smoke retry budget ~4.5 min; job timeouts 30 min (workers) / 25 min (packages).
- **`orun/compliance` / provenance**: not a job in ci.yml and not mentioned anywhere in the repo. It is the external Orunbase check described by the owner's skills (`~/.claude/skills/{orunbase,pr-provenance,task-branch-pr}`): branch `orun/<KEY>-<slug>`, trailer `Orun-Task: <KEY>` on every commit, one task per PR, `tasks/<KEY>.TaskContract.yaml` present and attached, diff inside the contract's `affects`, the `<!-- orun:manifest … -->` block in the PR body, skill revisions pinned, and `IMPLEMENTATION-STATUS.md` updated by the PR that lands a milestone's last task. PR #3 followed it (branch `orun/KP-1-the-spec`, trailers present).
- **Where work documents live** (nothing in AGENTS.md/README/operations.md says; established by PR #3 and the skills' defaults):
  - epic doc set: `specs/epics/<slug>/` — on main now: `specs/epics/keeper-core/{epic.yaml, README.md, design.md, implementation-plan.md, risks-and-open-questions.md, parity-check.md, IMPLEMENTATION-STATUS.md}`; `epic.yaml` is `apiVersion: orun.io/v1, kind: Epic, metadata.{name: keeper-core, key: NP}, spec.{title, summary, state: backlog, milestones[{name, exitCriteria[], tasks[]}]}` (NP0 lists `KP-1`; NP1–NP6 have `tasks: []`).
  - task contracts: `tasks/<KEY>.TaskContract.yaml` — on main: `tasks/KP-1.TaskContract.yaml` (`apiVersion: orun.io/v1, kind: TaskContract, metadata.name, spec.{goal, affects[], doneWhen[], gates: []}`). `orun task check KP-1` validates it offline (run against a copy: "complete yes").
  - no `work/` directory; **no `work:` section in `intent.yaml`**; no sync job in CI. `orun work` is "unknown command" in the local CLI 2.90.0, and CI pins 2.78.4.
- **Registering work on this version** (matches `implementation-plan.md` NP0): `orun task epic create --name … --slug keeper-core`, `orun task milestone create --epic keeper-core --name … --exit-criteria …` (in order), `orun task create --adopt NP-<n> --epic keeper-core --milestone mls_… [--title …]` (attaches `tasks/NP-<n>.TaskContract.yaml` if present; `orun task attach NP-<n>` to revise), `orun spec push specs/epics/keeper-core/*.md --epic keeper-core` (reads the committed HEAD), `orun pr open --task NP-<n>` / `orun pr check` / `orun pr land`. Or the MCP equivalents `epic_create`, `milestone_create`, `task_create` with `contract` + `adoptKey`. A task created without a contract parks at `in_review` after merge.
  Through the Orun Cloud MCP connector available to this session, `task_get keeper-core` on `ws_P02N2KWX` returned `{"epic":null}` and `task_list` returned 404 — either nothing is registered yet or that identity cannot see the workspace **(unverified)**.
- `.rebrand/values.json` records `epicSlug: "infra-baselining"` (the bootstrap's own epic, tasks `BASE-n`); do not edit that file.

## 11. Testing conventions

| Where | Runner | Notes |
|---|---|---|
| `tests/<component>/src/*.test.ts` | jest 29 + ts-jest `default-esm`, run as `node --experimental-vm-modules node_modules/jest/bin/jest.js` | source imported through `moduleNameMapper` aliases: `@<component>/(.*)` → `apps/<component>/src/$1.ts`, `@saas/contracts[/x]`, `@saas/db`, `@saas/db/(.*)` → `packages/db/src/$1/index.ts`; `"^(\\.{1,2}/.*)\\.js$": "$1"` strips `.js` |
| `packages/sdk`, `packages/cli`, `packages/webhook-verifier` | vitest (`vitest run`), tests in `src/__tests__/` | |
| apps and other packages | none | scripts are `build`, `typecheck`, `lint` only |
Style: handlers called directly with a fake `Env` and the `deps` seam (`createFakeProjectsRepo`, `createMockFetcher(body, status)` returning `{ fetch, connect }` cast to `Fetcher`); no Miniflare, no `@cloudflare/vitest-pool-workers`, no workerd. **There is no existing test that runs in the Workers runtime** — the NP1 "merge function test in the Workers runtime" needs new tooling (and a lockfile change). `tests/db/src/sqlite-schema.test.ts` is the one suite against a real engine (`node:sqlite`).
`tests/*/tsconfig.json` extends `tooling/tsconfig/base.json`, lists `paths` for the same aliases and `include`s the app's `src/**/*.ts`; `build` and `typecheck` are both `tsc --noEmit`.

**Run one worker's tests locally**
```bash
pnpm install --frozen-lockfile                 # whole workspace (a --filter install misses the app's own deps)
pnpm --filter @saas/projects-worker-tests test # or: cd tests/projects-worker && pnpm test
pnpm --filter @saas/api-edge wire:fixture      # REQUIRED once before tests/api-edge (see below)
pnpm exec turbo run test --filter=@saas/db-tests
```
Confirmed in a throwaway copy on Node 25.8.1 / pnpm 10.12.1 (the repo itself has no `node_modules`): policy-engine 182/182, projects-worker 172/172, db 608/608 (20 suites), web-console-next 272/272 (26 suites), api-edge 403/403 after the fixture render.
**Pre-existing failure on a fresh checkout**: `tests/api-edge` — `auth-facade`, `project-facade`, `org-facade` (12 tests) read the rendered, gitignored `apps/api-edge/wrangler.jsonc` and fail with ENOENT until `wire:fixture` has run. Root `pnpm test` (`turbo run test`, `dependsOn: ["^build"]`) does not render it. CI never notices because it never runs jest.
Not run here: the remaining suites, `pnpm typecheck`, `pnpm lint`, any build. `tests/events-worker` and `tests/webhooks-worker` are workspace packages without components.
Node: workers/tests/console components use `nodeVersion "22"`, packages and db-migrate `"20"`; root `engines` `node >=20`, `pnpm >=10` (`packageManager pnpm@10.12.1`).

## 12. Gotchas

- **`exactOptionalPropertyTypes: true`** (`tooling/tsconfig/base.json`): `{ x: undefined }` is not assignable to `{ x?: T }`. The codebase spreads conditionally — `...(actor.orgId && { orgId: actor.orgId })`, `{...(onClick ? { onClick } : {})}` — or types props as `T | undefined`.
- **`noUncheckedIndexedAccess: true`**: `match[1]`, `rows[0]`, `arr[i]` are `T | undefined`; the code uses `!` (`envIdMatch[1]!`, `result.rows[0]!`). Also `strict`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `esModuleInterop: false`, `composite: true` (tests and console turn `composite` off).
- **ESLint** (`tooling/eslint/index.js`, flat config, TS files only): `@typescript-eslint/no-unused-vars` error (prefix unused args with `_`), `no-explicit-any` warn, `no-console` warn except `warn`/`error` (structured `console.log` lines carry an `eslint-disable-next-line`), and a `no-restricted-syntax` **error** on any object property named `createdBy`, `revokedBy` or `updatedBy` whose value is a `*.subjectId` member expression ("decode it first with `uuidFromPublicId`"). The design stores public actor ids in `created_by`/`updated_by`; `{ createdBy: actor.subjectId }` will not lint — bind it to a local first or store UUIDs. Lint is not run by CI.
- **Do not edit**: `ai/context/deployment.md`; the README block between `<!-- 08-docs:begin -->` and `<!-- 08-docs:end -->`; any `apps/*/wrangler.jsonc` that has a template (rendered, gitignored); `pnpm-lock.yaml` by hand; `.rebrand/values.json`; `apps/web-console-next/console-artifact.pin.json`; `execution.state.workspace` in `intent.yaml`; an applied migration. Committed (not rendered) configs: `apps/policy-worker/wrangler.jsonc`, `apps/web-console-next/wrangler.jsonc`.
- **Stale comments**: text about AWS Secrets Manager, S3 state, Hyperdrive, Postgres, `cloudflare-pages-turbo` and "Pages" is left over; the truth is orun secrets, the Orun HTTP state backend, D1, and `cloudflare-workers-assets-turbo`. `tests/projects-worker` fakes `PLATFORM_DB` as `{ connectionString: "postgres://fake" }`. `packages/shared` and `packages/testing` are near-empty (ids/errors/fixtures) and unused by the workers.
- **Imports**: packages and most workers write relative imports with `.js`; api-edge mixes both. Packages are consumed as TypeScript source (`exports` point at `./src/*.ts`), so a type error in `packages/contracts` breaks every worker build.
- **Authorization failures are 404**, health is `GET /health` returning the envelope, and every binding is optional in `Env` — keep both habits or the shared test helpers and the console's error handling will not fit.
- **Public ids in, UUIDs inside**: the path carries `org_<hex>`; `fetchAuthorizationContext` and every repository want the UUID; events and responses want the public id again.
- **Request ids**: accepted from `x-request-id` if `/^[\w-]{1,128}$/`, else `req_<24 hex>`; echoed in every envelope.
- **Edge cache of the actor is 30 s**; a revoked session or removed member keeps working that long. Membership itself is read fresh per request by the resource worker.
- **A new env var for the console** must be a Worker `var` read through `resolveAppConfig`/`RUNTIME_KEYS` (runtime), or a `NEXT_PUBLIC_*` inlined at build (then the prebuilt artifact no longer applies — moot once sources change).
- **`deployCommand`/`dryRunCommand` in component.yaml are decorative** (`--env prod` hard-coded there is not what runs).
- **Local orun is 2.90.0, CI is v2.78.4**; `orun plan` on the default branch auto-pushes the catalog (`autopushCatalog: true`) — do not run it casually against this repo.
- The working tree moved during this mapping (PR #3 merged and was pulled: `b422b1f` → `84031d7`, 8 new files under `specs/` and `tasks/`, nothing else changed).
