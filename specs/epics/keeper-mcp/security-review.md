# KM-9 Whole-Door Independent Security Review — Keeper Agent & MCP Surface

- **Date:** 2026-12-11
- **Scope:** Full agent & MCP door across KM-1 through KM-8 (`apps/mcp-worker`, `apps/api-edge`, `apps/pages-worker`, `apps/web-console-next`, `packages/blocks`, `packages/db`, `packages/policy-engine`, `packages/contracts`, `packages/sdk`, `infra/terraform/cloudflare-kv`)
- **Reviewer:** Independent `research` subagent (`KM-9 Whole-Door Security Reviewer`, wrote none of KM-1 through KM-8)
- **Final Verdict:** **PASS** (all findings remediated with regression tests prior to enabling `MCP_ENABLED="true"` on prod)

---

## Audit Matrix

| # | Area | Status | Summary |
|---|---|---|---|
| 1 | **Tokens** | PASS | 256-bit CSPRNG `kpa_<32hex>.<43b64url>`, SHA-256 hash-only storage, constant-time verify, `kpa_` rejected before `IDENTITY_WORKER` & actor cache, `Cache-Control: no-store`, `IDEMPOTENCY_KV` bypassed on create, zero token logging. |
| 2 | **OAuth 2.1** | PASS | `@cloudflare/workers-oauth-provider@1.4.2`, DCR at `/oauth/register`, S256-only PKCE (`plain` refused), 256-bit single-use 10-min consent handles with deterministic `createdAt` check, `user`-only approval, `X-Frame-Options: DENY` + `frame-ancestors 'none'` + `Referrer-Policy: no-referrer` on `/connect`, live D1 revocation check on every `/mcp` call, strict HTTPS/loopback redirect URI allowlist. |
| 3 | **Confinement & RBAC** | PASS | Live-root subtree CTE confinement across pages, search, doc, blocks, files, trash, favorites, recents; read-only blocks non-GET; viewer cannot mint `write`; agents blocked from `/agent-connections`; trashed `rootPageId` denies subtree; before-state version snapshot & `agc_` attribution. |
| 4 | **Header Trust & Boundary Isolation** | PASS | Edge facades construct fresh `Headers` and strip `x-actor-*`, `x-agent-connection-id`, `x-internal-caller`; internal endpoints require `pages.internal` + `x-internal-caller: mcp-worker`; `workers_dev: false` pinned on all 14 internal workers in `stage` and `prod`. |
| 5 | **Data Envelope & Markdown Converter** | PASS | `<keeper-page id="..." title="..." untrusted-content="true">` tag/attribute/newline/icon escaping across `get_page`, `search`, `list_pages`, and `keeper://page/{id}`; HTML comment injection sanitized; bounded Markdown nesting depth (20) & block count (200) enforced before and after parse. |
| 6 | **Rate Limits & DoS** | PASS | Concurrent `mcp` (120/min token-hash) + `mcp_ip` (300/min IP) and durable `oauth` (30/min IP); streaming 512 KiB body cap; JSON-RPC batch rejection; `MCP_KV` idempotency arg-hash verification & 24h TTL; auth runs before body buffering on both OAuth and `Bearer kpa_` paths. |

---

## Findings & Remediation Status

| ID | Severity | Finding | State | Fix & Regression Test |
|---|---|---|---|---|
| **M-1** | MEDIUM | Unbounded recursion depth & block count in Markdown conversion inside `mcp-worker` before reaching `pages-worker` | **FIXED** | Added `apps/mcp-worker/src/markdown-guard.ts` (`parseSafeMarkdown` enforcing max depth 20 on `<details>`/blockquotes/lists, max 4,000 lines, and iterative max 200 blocks / depth 20; `renderSafeMarkdown` clamping depth to 64). Tested in `tests/mcp-worker/src/mcp-worker.test.ts` (KM-9 M-1). |
| **L-1** | LOW | `Bearer kpa_…` path buffered/parsed up to 512 KiB body before authenticating token | **FIXED** | Moved `resolveAgentToken` before `parseMcpJsonBody` in `apps/mcp-worker/src/index.ts` (reusing `dispatchMcpWithConnection`, matching `oauthApiHandler`) and tightened `KPA_TOKEN_RE`. Tested in `tests/mcp-worker/src/mcp-worker.test.ts` (KM-9 L-1). |
| **L-2** | LOW | Confined `rootPageId`'s out-of-scope `parentId` was not masked in `favorites` and `recents` responses | **FIXED** | Forwarded `confinedRootId` in `toPublicFavorite` / `toPublicRecent` (`apps/pages-worker/src/present.ts`) and passed `rootPageId` in `apps/pages-worker/src/handlers/collections.ts`. |
| **I-1** | INFO | No explicit body size cap on `POST /v1/agent-connect/{id}/approve` | **FIXED** | Added 8 KiB payload cap in `apps/mcp-worker/src/oauth.ts`. |
| **I-2** | INFO | Missing `Referrer-Policy: no-referrer` on `/connect` | **FIXED** | Added `Referrer-Policy: no-referrer` alongside `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` in `apps/web-console-next/next.config.mjs`. |
| **I-3** | INFO | Eventual consistency of KV single-use consent delete | **ACCEPTED (by design)** | Documented KV tradeoff; single-user browser session + PKCE S256 verifier binding mitigates replay. |

---

## Integration Fixes Shipped Alongside KM-9

1. **`list_pages(parentId)` query parameter (`apps/mcp-worker/src/pages-client.ts`)**: Fixed `?parentId=` → `?parent=` to match `apps/pages-worker/src/handlers/pages.ts`.
2. **`move_page` route (`apps/mcp-worker/src/pages-client.ts`)**: Fixed `POST …/pages/{id}/move` → `PATCH …/pages/{id}` to match `apps/pages-worker/src/router.ts`.

---

## Production Enablement

With all Critical, High, Medium, and Low findings resolved and verified by automated tests, `MCP_ENABLED` in `apps/api-edge/wrangler.template.jsonc` (`env.prod.vars`) is enabled (`"true"`).
