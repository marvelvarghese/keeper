import { TRASH_RETENTION_DAYS } from "@saas/contracts/pages";
import { appendEventAboutPage, isRestricted } from "../unnamed-events.js";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { SYNCED_ORPHAN_TTL_MS, createPagesRepository, createSyncedRepository } from "@saas/db/pages";
import type { Env } from "../env.js";
import { rememberRemoved } from "../knowledge/removed.js";
import { resolveFileStore } from "../handlers/shared.js";
import { filePublicId, orgPublicId, pagePublicId } from "../ids.js";

// KG-30: once a day, pages that have been in the trash for more than
// TRASH_RETENTION_DAYS are deleted for good, as "Delete for good" would: the
// subtree in one batch, its files' objects afterwards, and a `page.purged`
// event (by the system) for each. A page restored meanwhile is not touched:
// the batch deletes only pages still in the trash.

const BATCH = 50;
// 200 trees a run keeps a run well inside a Worker's subrequest limit; a
// backlog drains over a few days.
const ROUNDS = 4;

export interface PurgeSummary {
  purged: number;
  failed: number;
  /** KB-4: synced blocks shown on no page for 30 days, purged with their documents. */
  syncedPurged?: number;
  /** The list of expired pages could not be read. */
  listFailed?: boolean;
}

export async function purgeExpiredTrash(env: Env, now: Date = new Date()): Promise<PurgeSummary> {
  const summary: PurgeSummary = { purged: 0, failed: 0 };
  if (!env.PLATFORM_DB) return summary;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const store = resolveFileStore(env);
  const cutoff = new Date(now.getTime() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  try {
    const repo = createPagesRepository(executor);
    // Paged by (trashed_at, id), so pages that fail stay behind the cursor
    // and never hold back the ones after them.
    let after: { trashedAt: Date; id: string } | null = null;
    for (let round = 0; round < ROUNDS; round += 1) {
      const expired = await repo.listExpiredTrash(cutoff, BATCH, after);
      if (!expired.ok) {
        summary.listFailed = true;
        break;
      }
      const last = expired.value[expired.value.length - 1];
      if (!last || !last.trashedAt) break;
      after = { trashedAt: new Date(last.trashedAt), id: last.id };
      for (const page of expired.value) {
        const restricted = await isRestricted(executor, page.orgId, page.id);
        // KE-2: it waits a day rather than go without its mark.
        const marked = await rememberRemoved(executor, page.orgId, page.id, now).then(() => true, () => false);
        const purged = marked ? await repo.purgePageWithFiles(page.orgId as Uuid, page.id as Uuid, cutoff) : null;
        if (!purged?.ok) {
          summary.failed += 1;
          continue;
        }
        summary.purged += 1;
        const files = purged.value.deletedFiles;
        if (files.length > 0 && store) await store.delete(files.map((f) => f.r2Key)).catch(() => undefined);
        await appendEventAboutPage(executor, { teamspaceId: page.teamspaceId, restricted }, {
            event: {
              id: crypto.randomUUID(),
              type: "page.purged",
              version: 1,
              source: "pages-worker",
              occurredAt: now,
              actorType: "system",
              actorId: "pages-worker",
              orgId: page.orgId,
              subjectKind: "page",
              subjectId: page.id,
              subjectName: page.title || "Untitled",
              requestId: `trash-purge-${now.toISOString().slice(0, 10)}`,
              payload: {
                pageId: pagePublicId(page.id),
                orgId: orgPublicId(page.orgId),
                title: null,
                purgedCount: purged.value.purgedCount,
                reason: "trash_expired",
                fileIds: files.map((f) => filePublicId(f.id)),
              },
            },
            audit: {
              id: crypto.randomUUID(),
              category: "pages",
              description: `Deleted ${page.title ? `"${page.title}"` : "an untitled page"} for good after ${TRASH_RETENTION_DAYS} days in the trash`,
            },
          })
          .catch(() => undefined);
      }
      if (expired.value.length < BATCH) break;
    }
    // KB-4: synced blocks no page has shown for 30 days.
    const synced = await createSyncedRepository(executor).purgeOrphans(new Date(now.getTime() - SYNCED_ORPHAN_TTL_MS), BATCH, now);
    if (synced.ok && synced.value > 0) summary.syncedPurged = synced.value;
  } finally {
    await executor.dispose();
  }
  return summary;
}
