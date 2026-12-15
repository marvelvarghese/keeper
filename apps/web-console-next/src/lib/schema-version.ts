import { BLOCKS_SCHEMA_VERSION } from "@saas/blocks/schema";

/**
 * The editor schema version this build of the app was made with (KB-1).
 *
 * A page's document records the highest version that ever wrote it. An app
 * whose version is lower does not know every block the page may hold, and
 * y-prosemirror deletes, from the document it is bound to, any node its
 * schema does not know; so such an app must not save. It opens the page
 * read-only, and if a page outgrows it while open (another tab, a newer
 * app), the save it sends is refused with 409 `schema_too_new` and it turns
 * read-only then.
 */
export const APP_SCHEMA_VERSION: number = BLOCKS_SCHEMA_VERSION;

/** The line the page shows when it is read-only for this reason. */
export const SCHEMA_TOO_NEW_MESSAGE = "This page was edited with a newer version of Keeper. Reload to edit.";

/**
 * Whether a document written by `docSchemaVersion` is too new for an app of
 * `appSchemaVersion`. A server from before KB-1 states no version: its
 * documents were all written by version 1.
 */
export function isDocTooNewForApp(
  docSchemaVersion: number | null | undefined,
  appSchemaVersion: number = APP_SCHEMA_VERSION,
): boolean {
  const doc = typeof docSchemaVersion === "number" && Number.isFinite(docSchemaVersion) ? docSchemaVersion : 1;
  return doc > appSchemaVersion;
}
