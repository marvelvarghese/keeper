import type { FileStore } from "./files/store.js";

export interface Env {
  PLATFORM_DB?: D1Database;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  FILES?: R2Bucket;
  /** Injectable store seam for tests. */
  FILE_STORE?: FileStore;
  FILE_URL_SECRET?: string;
  PUBLIC_API_ORIGIN?: string;
  /** Injectable fetch & timeout for link-preview tests. */
  PREVIEW_FETCH?: typeof fetch;
  PREVIEW_TIMEOUT_MS?: number;
  ENVIRONMENT: string;
}
