export interface Env {
  PAGES_WORKER?: Fetcher;
  MEMBERSHIP_WORKER?: Fetcher;
  MCP_KV?: KVNamespace;
  APP_ORIGIN?: string;
  ENVIRONMENT?: string;
}
