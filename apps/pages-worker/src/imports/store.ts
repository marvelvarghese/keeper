// The rows of an import: kp_import_jobs and kp_import_items (KR-4).

import {
  IMPORT_ACTIVE_MAX,
  IMPORT_ACTIVE_PER_PERSON_MAX,
  IMPORT_ERRORS_MAX,
  IMPORT_STALE_MS,
  type ImportErrorLine,
  type ImportSource,
  type ImportState,
  type PublicImportJob,
} from "@saas/contracts/imports";
import { executeBatch, selectWhereIn, type SqlExecutor, type SqlStatement } from "@saas/db/d1";
import { uuidToHex, type Uuid } from "@saas/db/ids";
import { pagePublicId } from "../ids.js";
import type { ItemKind, PlannedItem } from "./plan.js";

export type ImportPhase = "plan" | "create" | "images" | "fill" | "finish";

export interface ImportJobRow {
  id: Uuid;
  orgId: Uuid;
  createdBy: string;
  source: ImportSource;
  fileName: string;
  zipKey: string;
  zipSize: number;
  parentId: Uuid | null;
  rootPageId: Uuid | null;
  state: ImportState;
  phase: ImportPhase;
  total: number;
  done: number;
  errorCount: number;
  errors: ImportErrorLine[];
  failures: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface ImportItemRow extends PlannedItem {
  pageId: Uuid | null;
  fileId: Uuid | null;
  state: "pending" | "created" | "filled" | "failed";
}

export function importJobPublicId(uuid: string): string {
  return `imp_${uuidToHex(uuid)}`;
}

function parseErrors(raw: unknown): ImportErrorLine[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ImportErrorLine[]) : [];
  } catch {
    return [];
  }
}

function mapJob(row: Record<string, unknown>): ImportJobRow {
  return {
    id: row.id as Uuid,
    orgId: row.org_id as Uuid,
    createdBy: row.created_by as string,
    source: row.source as ImportSource,
    fileName: row.file_name as string,
    zipKey: row.zip_key as string,
    zipSize: Number(row.zip_size),
    parentId: (row.parent_id as Uuid | null) ?? null,
    rootPageId: (row.root_page_id as Uuid | null) ?? null,
    state: row.state as ImportState,
    phase: row.phase as ImportPhase,
    total: Number(row.total),
    done: Number(row.done),
    errorCount: Number(row.error_count),
    errors: parseErrors(row.errors),
    failures: Number(row.failures),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    finishedAt: (row.finished_at as string | null) ?? null,
  };
}

function mapItem(row: Record<string, unknown>): ImportItemRow {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    path: row.path as string,
    kind: row.kind as ItemKind,
    parentPath: (row.parent_path as string | null) ?? null,
    depth: Number(row.depth),
    title: row.title as string,
    zipOffset: num(row.zip_offset),
    csize: num(row.csize),
    usize: num(row.usize),
    method: num(row.method),
    crc: num(row.crc),
    flags: num(row.flags),
    archive: (row.archive as string | null) ?? null,
    data: (row.data as string | null) ?? null,
    pageId: (row.page_id as Uuid | null) ?? null,
    fileId: (row.file_id as Uuid | null) ?? null,
    state: row.state as ImportItemRow["state"],
  };
}

export function toPublicImportJob(job: ImportJobRow): PublicImportJob {
  return {
    id: importJobPublicId(job.id),
    source: job.source,
    state: job.state,
    fileName: job.fileName,
    parentId: job.parentId ? pagePublicId(job.parentId) : null,
    rootPageId: job.rootPageId ? pagePublicId(job.rootPageId) : null,
    total: job.total,
    done: job.done,
    errorCount: job.errorCount,
    errors: job.errors,
    createdBy: job.createdBy,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
  };
}

export function createImportStore(db: SqlExecutor) {
  return {
    /**
     * Records a queued job, unless the workspace already has
     * `IMPORT_ACTIVE_MAX` (or the member `IMPORT_ACTIVE_PER_PERSON_MAX`)
     * queued or running and fresh: one statement, so uploads racing each other
     * cannot all pass. Null when refused.
     */
    async insertJob(job: {
      id: Uuid;
      orgId: Uuid;
      createdBy: string;
      source: ImportSource;
      fileName: string;
      zipKey: string;
      zipSize: number;
      parentId: Uuid | null;
      now: Date;
    }): Promise<ImportJobRow | null> {
      const at = job.now.toISOString();
      const fresh = new Date(job.now.getTime() - IMPORT_STALE_MS).toISOString();
      const result = await db.execute(
        `INSERT INTO kp_import_jobs (id, org_id, created_by, source, file_name, zip_key, zip_size, parent_id, state, phase, created_at, updated_at)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, 'queued', 'plan', $9, $9
         WHERE (SELECT COUNT(*) FROM kp_import_jobs WHERE org_id = $2 AND state IN ('queued', 'running') AND updated_at > $10) < $11
           AND (SELECT COUNT(*) FROM kp_import_jobs WHERE org_id = $2 AND created_by = $3 AND state IN ('queued', 'running') AND updated_at > $10) < $12
         RETURNING *`,
        [job.id, job.orgId, job.createdBy, job.source, job.fileName, job.zipKey, job.zipSize, job.parentId, at, fresh, IMPORT_ACTIVE_MAX, IMPORT_ACTIVE_PER_PERSON_MAX],
      );
      return result.rows[0] ? mapJob(result.rows[0]) : null;
    },


    async deleteJob(jobId: Uuid): Promise<void> {
      await db.execute(`DELETE FROM kp_import_jobs WHERE id = $1`, [jobId]);
    },

    /** Queued or running jobs that have not moved since `before`: the daily sweep fails them. */
    async staleJobs(before: Date, limit: number): Promise<ImportJobRow[]> {
      const result = await db.execute(
        `SELECT * FROM kp_import_jobs WHERE state IN ('queued', 'running') AND updated_at < $1 ORDER BY updated_at LIMIT $2`,
        [before.toISOString(), limit],
      );
      return result.rows.map(mapJob);
    },

    /** Counts a step as begun, before its work: a step that kills its isolate still counts. */
    async beginStep(jobId: Uuid, now: Date): Promise<void> {
      await db.execute(`UPDATE kp_import_jobs SET failures = failures + 1, updated_at = $2 WHERE id = $1`, [jobId, now.toISOString()]);
    },

    /** Every page and file an item made, by path: what links in the import's files may point at. */
    async linkTargets(jobId: Uuid): Promise<Map<string, Pick<ImportItemRow, "kind" | "pageId" | "fileId">>> {
      const result = await db.execute(
        `SELECT path, kind, page_id, file_id FROM kp_import_items WHERE job_id = $1 AND (page_id IS NOT NULL OR file_id IS NOT NULL)`,
        [jobId],
      );
      const out = new Map<string, Pick<ImportItemRow, "kind" | "pageId" | "fileId">>();
      for (const row of result.rows) {
        out.set(row.path as string, {
          kind: row.kind as ItemKind,
          pageId: (row.page_id as Uuid | null) ?? null,
          fileId: (row.file_id as Uuid | null) ?? null,
        });
      }
      return out;
    },

    async getJob(jobId: Uuid): Promise<ImportJobRow | null> {
      const result = await db.execute(`SELECT * FROM kp_import_jobs WHERE id = $1`, [jobId]);
      return result.rows[0] ? mapJob(result.rows[0]) : null;
    },

    async listJobs(orgId: Uuid, createdBy: string, limit: number): Promise<ImportJobRow[]> {
      const result = await db.execute(
        `SELECT * FROM kp_import_jobs WHERE org_id = $1 AND created_by = $2 ORDER BY created_at DESC, id DESC LIMIT $3`,
        [orgId, createdBy, limit],
      );
      return result.rows.map(mapJob);
    },


    async updateJob(
      jobId: Uuid,
      fields: Partial<Pick<ImportJobRow, "state" | "phase" | "rootPageId" | "total" | "failures" | "finishedAt">> & {
        addDone?: number;
        addErrors?: ImportErrorLine[];
      },
      now: Date,
      onlyIfActive = true,
    ): Promise<boolean> {
      const sets: string[] = ["updated_at = $2"];
      const params: unknown[] = [jobId, now.toISOString()];
      const add = (sql: string, value: unknown) => {
        params.push(value);
        sets.push(sql.replace("?", `$${params.length}`));
      };
      if (fields.state !== undefined) add("state = ?", fields.state);
      if (fields.phase !== undefined) add("phase = ?", fields.phase);
      if (fields.rootPageId !== undefined) add("root_page_id = ?", fields.rootPageId);
      if (fields.total !== undefined) add("total = ?", fields.total);
      if (fields.failures !== undefined) add("failures = ?", fields.failures);
      if (fields.finishedAt !== undefined) add("finished_at = ?", fields.finishedAt);
      if (fields.addDone) add("done = done + ?", fields.addDone);
      if (fields.addErrors && fields.addErrors.length > 0) {
        // Kept to the first IMPORT_ERRORS_MAX lines; the count goes on.
        const current = await this.getJob(jobId);
        const merged = [...(current?.errors ?? []), ...fields.addErrors].slice(0, IMPORT_ERRORS_MAX);
        add("errors = ?", JSON.stringify(merged.map((e) => ({ path: e.path.slice(0, 300), reason: e.reason.slice(0, 300) }))));
        add("error_count = error_count + ?", fields.addErrors.length);
      }
      const guard = onlyIfActive ? ` AND state IN ('queued', 'running')` : "";
      const result = await db.execute(`UPDATE kp_import_jobs SET ${sets.join(", ")} WHERE id = $1${guard} RETURNING id`, params);
      return result.rowCount > 0;
    },

    async insertItems(jobId: Uuid, items: PlannedItem[]): Promise<void> {
      const CHUNK = 200;
      for (let i = 0; i < items.length; i += CHUNK) {
        const statements: SqlStatement[] = items.slice(i, i + CHUNK).map((item) => ({
          text: `INSERT OR IGNORE INTO kp_import_items (job_id, path, kind, parent_path, depth, title, zip_offset, csize, usize, method, crc, flags, archive, data)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          params: [
            jobId,
            item.path,
            item.kind,
            item.parentPath,
            item.depth,
            item.title,
            item.zipOffset,
            item.csize,
            item.usize,
            item.method,
            item.crc,
            item.flags,
            item.archive ?? null,
            item.data ?? null,
          ],
        }));
        await executeBatch(db, statements);
      }
    },

    async pendingItems(jobId: Uuid, kinds: ItemKind[], state: ImportItemRow["state"], limit: number): Promise<ImportItemRow[]> {
      const placeholders = kinds.map((_, i) => `$${i + 3}`).join(", ");
      const result = await db.execute(
        `SELECT * FROM kp_import_items WHERE job_id = $1 AND state = $2 AND kind IN (${placeholders})
         ORDER BY depth, path LIMIT $${kinds.length + 3}`,
        [jobId, state, ...kinds, limit],
      );
      return result.rows.map(mapItem);
    },

    async itemsByPath(jobId: Uuid, paths: string[]): Promise<Map<string, ImportItemRow>> {
      const out = new Map<string, ImportItemRow>();
      if (paths.length === 0) return out;
      const rows = await selectWhereIn<Record<string, unknown>>(
        db,
        paths,
        (list) => `SELECT * FROM kp_import_items WHERE job_id = $1 AND path IN (${list})`,
        [jobId],
      );
      for (const row of rows) {
        const item = mapItem(row);
        out.set(item.path, item);
      }
      return out;
    },

    async setItem(
      jobId: Uuid,
      path: string,
      fields: { state: ImportItemRow["state"]; pageId?: Uuid | null; fileId?: Uuid | null; title?: string },
    ): Promise<void> {
      await db.execute(
        `UPDATE kp_import_items
         SET state = $3, page_id = COALESCE($4, page_id), file_id = COALESCE($5, file_id), title = COALESCE($6, title)
         WHERE job_id = $1 AND path = $2`,
        [jobId, path, fields.state, fields.pageId ?? null, fields.fileId ?? null, fields.title ?? null],
      );
    },

    /** Pages this import made that still have no document at all. */
    async unseededPages(jobId: Uuid, orgId: Uuid, limit: number): Promise<Uuid[]> {
      const result = await db.execute<{ page_id: string }>(
        `SELECT i.page_id FROM kp_import_items i
         JOIN kp_pages p ON p.id = i.page_id AND p.org_id = $2 AND p.trashed_at IS NULL
         LEFT JOIN kp_page_docs d ON d.page_id = i.page_id
         WHERE i.job_id = $1 AND i.page_id IS NOT NULL AND d.page_id IS NULL
         ORDER BY i.depth, i.path LIMIT $3`,
        [jobId, orgId, limit],
      );
      return result.rows.map((r) => r.page_id as Uuid);
    },
  };
}

export type ImportStore = ReturnType<typeof createImportStore>;
