export interface Env {
  PLATFORM_DB?: D1Database;
  IDENTITY_WORKER?: Fetcher;
  MEMBERSHIP_WORKER?: Fetcher;
  PROJECTS_WORKER?: Fetcher;
  EVENTS_WORKER?: Fetcher;
  CONFIG_WORKER?: Fetcher;
  WEBHOOKS_WORKER?: Fetcher;
  METERING_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  NOTIFICATIONS_WORKER?: Fetcher;
  INTEGRATIONS_WORKER?: Fetcher;
  PAGES_WORKER?: Fetcher;
  MCP_WORKER?: Fetcher;
  MEETINGS_WORKER?: Fetcher;
  /** KC-2: sync-worker, the live rooms (src/room-facade.ts). */
  SYNC_WORKER?: Fetcher;
  // Optional KV binding backing the Stripe-style idempotency replay store
  // (Task 0095). Absent on `dev` (no live worker) and absent on the older
  // verify-only stages. When unbound, `replayOrExecute` degrades to a
  // direct downstream forward — never 5xx.
  IDEMPOTENCY_KV?: KVNamespace;
  // Durable Object namespace backing the per-(scope,key) rate-limit counters
  // (PERF5 Stage B). Each bucket key maps to one DO instance for an atomic,
  // race-free token bucket without a KV write on the hot path. Absent on
  // dev/local, where the limiter falls back to the KV path (then fail-open).
  RATE_LIMITER_DO?: DurableObjectNamespace;
  ENVIRONMENT: string;
  CONSOLE_CUSTOM_DOMAIN?: string;
  // More origins the app is served on, comma-separated full origins
  // (`https://memorize.work,https://www.memorize.work`). Answered by CORS and
  // used for links like CONSOLE_CUSTOM_DOMAIN, without the Terraform-managed
  // custom-domain attachment that name drives. Deploy-time var, not a secret.
  CONSOLE_EXTRA_ORIGINS?: string;
  // M0 / Solo profile switch. "true" runs the single-user B2C profile (see
  // ./solo-mode.ts); absent or any other value keeps the full multi-tenant
  // baseline. Deploy-time wrangler var, not a secret.
  SOLO_MODE?: string;
  // MCP server gate (keeper-mcp design §9). "true" in dev and stage, "false"
  // in prod until KM-9's review passes; when false, /mcp answers 404.
  MCP_ENABLED?: string;
}
