import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  PAGES_WORKER?: Fetcher;
  MEMBERSHIP_WORKER?: Fetcher;
  MCP_KV?: KVNamespace;
  /** Alias populated at runtime from MCP_KV for @cloudflare/workers-oauth-provider. */
  OAUTH_KV?: KVNamespace;
  /** Injected by @cloudflare/workers-oauth-provider on defaultHandler requests. */
  OAUTH_PROVIDER?: OAuthHelpers;
  APP_ORIGIN?: string;
  ENVIRONMENT?: string;
}
