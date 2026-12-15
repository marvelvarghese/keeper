export interface Env {
  PLATFORM_DB?: D1Database;
  PAGES_WORKER?: Fetcher;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  ENVIRONMENT: string;
}
