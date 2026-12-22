import type { FileStore } from "./files/store.js";

export interface Env {
  PLATFORM_DB?: D1Database;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  /** KT-2: a teamspace is a project; creating one creates it there. */
  PROJECTS_WORKER?: Fetcher;
  FILES?: R2Bucket;
  /** Injectable store seam for tests. */
  FILE_STORE?: FileStore;
  FILE_URL_SECRET?: string;
  PUBLIC_API_ORIGIN?: string;
  /** Injectable fetch & timeout for link-preview tests. */
  PREVIEW_FETCH?: typeof fetch;
  PREVIEW_TIMEOUT_MS?: number;
  /** KB-5: injectable fetch for the embed resolve route's oEmbed calls (tests). */
  EMBED_FETCH?: typeof fetch;
  /** KB-7: the per-workspace scheduler (WorkspaceScheduler): reminders' alarms. */
  SCHEDULER?: DurableObjectNamespace;
  /** KU-7: holds the GitHub App; says what a pull request is like. Absent: every URL is a plain link. */
  INTEGRATIONS_WORKER?: Fetcher;
  ENVIRONMENT: string;
  /**
   * KC-2: the live rooms. Every merge not made by a room is sent to the
   * page's room, fire and forget, so people with the page open see it.
   */
  SYNC_WORKER?: Fetcher;
  /** KC-10: email for inbox items (notifications-worker), and recipients' addresses (identity-worker). */
  NOTIFICATIONS_WORKER?: Fetcher;
  IDENTITY_WORKER?: Fetcher;
  /** KC-10: the app's origin, for the links in those emails. */
  APP_ORIGIN?: string;
  /** KS-7: on stage, a guest's share link comes back in the answer instead of an email. */
  DEBUG_DELIVERY?: string;
  /** KU-6: 64 hex characters that encrypt what a workspace keeps secret here (secret-box.ts). Never replaced: what it encrypted could not be read again. */
  KEEPER_SECRET_KEY?: string;
  /** KU-6: injectable fetch and wait for posting to Slack (tests). */
  SLACK_FETCH?: typeof fetch;
  SLEEP?: (ms: number) => Promise<void>;
  /** KR-4: one ImportJob Durable Object per import, named by the job's id. */
  IMPORT_JOBS?: DurableObjectNamespace;
}
