// A deleted snapshot's file goes too (KY-1). The row is marked first, with the
// transcript or by itself, and forgotten once pages-worker has deleted the
// file: what fails here, the sweeper tries again.

import type { Uuid } from "@saas/db/ids";
import type { SnapshotsRepository } from "@saas/db/meetings";
import type { Env } from "../env.js";
import { filePublicId, orgPublicId } from "../ids.js";
import { deleteFiles } from "../pages-client.js";

/** As many as pages-worker takes at once: what one meeting has at most. */
export const FILES_AT_ONCE = 100;

/** Delete the files of snapshots marked as deleted: one meeting's, or anyone's. Answers how many went. */
export async function deleteGoneSnapshots(env: Env, repo: SnapshotsRepository, requestId: string, of?: { orgId: Uuid; meetingId: Uuid }): Promise<number> {
  if (!env.PAGES_WORKER) return 0;
  const gone = await repo.listGone(FILES_AT_ONCE, of);
  if (!gone.ok) return 0;
  const byOrg = new Map<Uuid, Array<{ id: string; fileId: string }>>();
  for (const { id, orgId, fileId } of gone.value) byOrg.set(orgId, [...(byOrg.get(orgId) ?? []), { id, fileId }]);
  let deleted = 0;
  for (const [orgId, snapshots] of byOrg) {
    if (!(await deleteFiles(env.PAGES_WORKER, orgPublicId(orgId), snapshots.map((s) => filePublicId(s.fileId)), requestId))) continue;
    const forgotten = await repo.forget(snapshots.map((s) => s.id));
    if (forgotten.ok) deleted += snapshots.length;
  }
  return deleted;
}
