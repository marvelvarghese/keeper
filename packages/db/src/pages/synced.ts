// keeper-blocks KB-4: synced blocks (design 2.4).
//
// A synced block is one document shown on several pages. Its document is a
// kp_page_docs row keyed by `syncedDocKey(id)` (`syn:<uuid>`), its projection
// kp_blocks rows under the same key, and its versions kp_page_versions rows
// under it: none of those tables has a foreign key to kp_pages. The key is
// NOT the bare UUID: page ids are UUIDs a client may choose (KN-1), and a
// page created with a synced block's id would otherwise open, overwrite and
// purge that block's document through the page routes (KB-4 review). kp_synced_refs lists the pages that
// show it and is derived from those pages' documents on every merge
// (`syncedRefStatements`, in the page's own batch), so it never disagrees
// with them.

import type { SqlExecutor, SqlStatement } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { BLOCK_STATEMENTS_PER_BATCH, blockInsertStatements } from "./repository.js";
import type { BlockRow, PagesResult } from "./types.js";

/** A synced block orphaned (shown on no page) this long is purged. */
export const SYNCED_ORPHAN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A synced document keeps at most a version per ten minutes of editing… */
export const SYNCED_VERSION_INTERVAL_MS = 10 * 60 * 1000;
/** …and its newest this many. */
export const SYNCED_VERSION_RETENTION = 50;

const SEQ_GUARD_RE = /NOT NULL constraint failed: kp_page_docs\.seq/i;

/** The key of a synced block's document, projection and versions: never a page id (those are bare UUIDs). */
export function syncedDocKey(syncedId: string): string {
  return `syn:${syncedId}`;
}

export interface SyncedBlock {
  id: Uuid;
  orgId: Uuid;
  originPageId: Uuid;
  createdBy: string;
  createdAt: string;
  orphanedAt: string | null;
}

export interface StoredSyncedDoc {
  block: SyncedBlock;
  stateB64: string | null;
  seq: number;
  schemaVersion: number;
}

export interface SaveSyncedDocInput {
  orgId: Uuid;
  syncedId: Uuid;
  expectedSeq: number;
  stateB64: string;
  blocks: BlockRow[];
  actor: string;
  actorType: string;
  now: Date;
  schemaVersion: number;
}

/** One page's reference to a synced block: the syncedBlock's id in that page. */
export interface SyncedRef {
  syncedId: Uuid;
  blockId: string;
}

type Row = Record<string, unknown>;

function mapBlock(row: Row): SyncedBlock {
  return {
    id: String(row.id) as Uuid,
    orgId: String(row.org_id) as Uuid,
    originPageId: String(row.origin_page_id) as Uuid,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    orphanedAt: row.orphaned_at == null ? null : String(row.orphaned_at),
  };
}

function internal(message: string): PagesResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) return String((err as { message: unknown }).message ?? "");
  return String(err ?? "");
}

/**
 * The statements that rebuild a page's references from its projection, for
 * the page's merge batch. Only ids of synced blocks of the same workspace are
 * kept (a forged or foreign id names nothing). Synced blocks the page stopped
 * showing are marked orphaned when no page shows them any more; those it
 * shows are un-orphaned. `refs` must already be filtered to what the actor
 * may reference (pages-worker checks access before the merge).
 */
export function syncedRefStatements(orgId: Uuid, pageId: Uuid, refs: readonly SyncedRef[], now: Date): SqlStatement[] {
  const at = now.toISOString();
  const json = JSON.stringify(refs.map((r) => ({ s: r.syncedId, b: r.blockId })));
  return [
    // Those this page showed and no other page shows: orphaned (undone
    // below for those it still shows).
    {
      text: `UPDATE kp_synced_blocks SET orphaned_at = COALESCE(orphaned_at, $3)
             WHERE org_id = $1 AND id IN (SELECT synced_id FROM kp_synced_refs WHERE org_id = $1 AND page_id = $2)
               AND NOT EXISTS (SELECT 1 FROM kp_synced_refs r WHERE r.synced_id = kp_synced_blocks.id AND r.page_id <> $2)`,
      params: [orgId, pageId, at],
    },
    { text: `DELETE FROM kp_synced_refs WHERE org_id = $1 AND page_id = $2`, params: [orgId, pageId] },
    {
      text: `INSERT OR IGNORE INTO kp_synced_refs (synced_id, page_id, block_id, org_id)
             SELECT json_extract(j.value, '$.s'), $2, json_extract(j.value, '$.b'), $1
             FROM json_each($3) AS j
             WHERE EXISTS (SELECT 1 FROM kp_synced_blocks s WHERE s.id = json_extract(j.value, '$.s') AND s.org_id = $1)`,
      params: [orgId, pageId, json],
    },
    // What this page shows is not an orphan.
    {
      text: `UPDATE kp_synced_blocks SET orphaned_at = NULL
             WHERE org_id = $1 AND orphaned_at IS NOT NULL
               AND id IN (SELECT r.synced_id FROM kp_synced_refs r WHERE r.org_id = $1 AND r.page_id = $2)`,
      params: [orgId, pageId],
    },
  ];
}

export interface SyncedRepository {
  create(input: { id: Uuid; orgId: Uuid; originPageId: Uuid; createdBy: string; now: Date }): Promise<PagesResult<SyncedBlock>>;
  get(orgId: Uuid, id: Uuid): Promise<PagesResult<SyncedBlock>>;
  getDoc(orgId: Uuid, id: Uuid): Promise<PagesResult<StoredSyncedDoc>>;
  saveDoc(input: SaveSyncedDocInput): Promise<PagesResult<{ seq: number }>>;
  /**
   * The live pages that show it: the pages its access comes from. The page it
   * was made on counts only until some page shows it (so its maker can put
   * it in that page); after that only the pages showing it do (KB-4 review).
   */
  accessPages(orgId: Uuid, id: Uuid): Promise<PagesResult<{ block: SyncedBlock; pageIds: Uuid[] }>>;
  /** The synced ids the page already shows (a reference kept needs no new check). */
  refsOfPage(orgId: Uuid, pageId: Uuid): Promise<PagesResult<Uuid[]>>;
  /** The `blockId|syn_…` pairs of the syncedBlock rows in the page's stored projection. */
  syncedBlocksInProjection(orgId: Uuid, pageId: Uuid): Promise<PagesResult<Set<string>>>;
  /** Purge synced blocks orphaned before `before`, with their documents, projections and versions. */
  purgeOrphans(before: Date, limit: number, now?: Date): Promise<PagesResult<number>>;
}

export function createSyncedRepository(executor: SqlExecutor): SyncedRepository {
  return {
    async create(input) {
      const at = input.now.toISOString();
      try {
        await executor.execute(
          `INSERT INTO kp_synced_blocks (id, org_id, origin_page_id, created_by, created_at, orphaned_at)
           VALUES ($1, $2, $3, $4, $5, $5)`,
          [input.id, input.orgId, input.originPageId, input.createdBy, at],
        );
        // Orphaned from the start: until a page's merge references it, it is shown nowhere.
        return {
          ok: true,
          value: { id: input.id, orgId: input.orgId, originPageId: input.originPageId, createdBy: input.createdBy, createdAt: at, orphanedAt: at },
        };
      } catch {
        return internal("Failed to create synced block");
      }
    },

    async get(orgId, id) {
      try {
        const res = await executor.execute<Row>(`SELECT * FROM kp_synced_blocks WHERE org_id = $1 AND id = $2`, [orgId, id]);
        const row = res.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapBlock(row) };
      } catch {
        return internal("Failed to read synced block");
      }
    },

    async getDoc(orgId, id) {
      try {
        const res = await executor.execute<Row>(
          `SELECT s.*, d.state_b64, d.seq, d.schema_version
           FROM kp_synced_blocks s LEFT JOIN kp_page_docs d ON d.page_id = 'syn:' || s.id AND d.org_id = s.org_id
           WHERE s.org_id = $1 AND s.id = $2`,
          [orgId, id],
        );
        const row = res.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return {
          ok: true,
          value: {
            block: mapBlock(row),
            stateB64: (row.state_b64 as string | null) ?? null,
            seq: row.seq == null ? 0 : Number(row.seq),
            schemaVersion: row.schema_version == null ? 1 : Number(row.schema_version),
          },
        };
      } catch {
        return internal("Failed to read synced document");
      }
    },

    async saveDoc(input) {
      const key = syncedDocKey(input.syncedId);
      const inserts = blockInsertStatements(input.orgId, key, input.blocks);
      if (inserts.length > BLOCK_STATEMENTS_PER_BATCH) return { ok: false, error: { kind: "too_large" } };
      const now = input.now.toISOString();
      const cutoff = new Date(input.now.getTime() - SYNCED_VERSION_INTERVAL_MS).toISOString();
      const statements: SqlStatement[] = [
        // The optimistic check, as for a page (repository.ts saveDoc): a lost
        // race or a purged synced block makes seq NULL and aborts the batch.
        {
          text: `INSERT INTO kp_page_docs (page_id, org_id, state_b64, seq, updated_at, schema_version)
                 VALUES ($1, $2, $3, (SELECT 1 FROM kp_synced_blocks WHERE org_id = $2 AND id = $7), $4, $6)
                 ON CONFLICT (page_id) DO UPDATE SET
                   state_b64 = excluded.state_b64,
                   updated_at = excluded.updated_at,
                   schema_version = MAX(kp_page_docs.schema_version, $6),
                   seq = CASE WHEN kp_page_docs.seq = $5 AND kp_page_docs.org_id = $2 THEN kp_page_docs.seq + 1 ELSE NULL END
                 RETURNING seq`,
          params: [key, input.orgId, input.stateB64, now, input.expectedSeq, input.schemaVersion, input.syncedId],
        },
        // A version at most every ten minutes, the newest fifty kept.
        {
          text: `INSERT INTO kp_page_versions (id, page_id, org_id, actor, actor_type, reason, state_b64, created_at)
                 SELECT $1, $2, $3, $4, $5, 'autosave', $6, $7
                 WHERE NOT EXISTS (SELECT 1 FROM kp_page_versions WHERE page_id = $2 AND created_at >= $8)`,
          params: [crypto.randomUUID(), key, input.orgId, input.actor, input.actorType, input.stateB64, now, cutoff],
        },
        {
          text: `DELETE FROM kp_page_versions
                 WHERE org_id = $2 AND id IN (
                   SELECT id FROM kp_page_versions WHERE page_id = $1
                   ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET $3)`,
          params: [key, input.orgId, SYNCED_VERSION_RETENTION],
        },
        { text: `DELETE FROM kp_blocks WHERE page_id = $1`, params: [key] },
        ...inserts,
      ];
      try {
        const results = await executeBatch(executor, statements);
        const row = results[0]?.rows[0];
        if (!row || row.seq == null) return internal("Failed to save synced document");
        return { ok: true, value: { seq: Number(row.seq) } };
      } catch (err) {
        if (SEQ_GUARD_RE.test(messageOf(err))) return { ok: false, error: { kind: "conflict", entity: "page_doc" } };
        return internal("Failed to save synced document");
      }
    },

    async accessPages(orgId, id) {
      try {
        // Live pages only: a page in the trash lends no access.
        const res = await executor.execute<Row>(
          `SELECT s.*,
             (SELECT json_group_array(DISTINCT p.id) FROM kp_pages p
               WHERE p.org_id = s.org_id AND p.trashed_at IS NULL
                 AND ((p.id = s.origin_page_id
                       AND NOT EXISTS (SELECT 1 FROM kp_synced_refs r0 WHERE r0.synced_id = s.id AND r0.org_id = s.org_id))
                      OR p.id IN (SELECT r.page_id FROM kp_synced_refs r WHERE r.synced_id = s.id AND r.org_id = s.org_id))) AS live_pages
           FROM kp_synced_blocks s WHERE s.org_id = $1 AND s.id = $2`,
          [orgId, id],
        );
        const row = res.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        const pageIds = JSON.parse(String(row.live_pages ?? "[]")) as Uuid[];
        return { ok: true, value: { block: mapBlock(row), pageIds } };
      } catch {
        return internal("Failed to read synced block");
      }
    },

    async refsOfPage(orgId, pageId) {
      try {
        const res = await executor.execute<Row>(
          `SELECT DISTINCT synced_id FROM kp_synced_refs WHERE org_id = $1 AND page_id = $2`,
          [orgId, pageId],
        );
        return { ok: true, value: res.rows.map((r) => String(r.synced_id) as Uuid) };
      } catch {
        return internal("Failed to read synced references");
      }
    },

    async syncedBlocksInProjection(orgId, pageId) {
      try {
        const res = await executor.execute<Row>(
          `SELECT id, json_extract(props, '$.syncedId') AS synced_id FROM kp_blocks
           WHERE page_id = $1 AND org_id = $2 AND type = 'syncedBlock'`,
          [pageId, orgId],
        );
        return { ok: true, value: new Set(res.rows.map((r) => `${String(r.id)}|${String(r.synced_id ?? "")}`)) };
      } catch {
        return internal("Failed to read the projection");
      }
    },

    async purgeOrphans(before, limit, now = new Date()) {
      // Shown means referenced from a page that still exists (in the trash
      // counts: it may be restored). A page purged for good leaves its
      // references behind; they show nothing.
      const unshown = `NOT EXISTS (SELECT 1 FROM kp_synced_refs r JOIN kp_pages p ON p.id = r.page_id AND p.org_id = r.org_id
                                   WHERE r.synced_id = kp_synced_blocks.id)`;
      try {
        // Start the clock on blocks whose last page went without a merge saying so.
        await executor.execute(
          `UPDATE kp_synced_blocks SET orphaned_at = $1 WHERE orphaned_at IS NULL AND ${unshown}`,
          [now.toISOString()],
        );
        const res = await executor.execute<Row>(
          `SELECT id FROM kp_synced_blocks
           WHERE orphaned_at IS NOT NULL AND orphaned_at < $1 AND ${unshown}
           ORDER BY orphaned_at LIMIT $2`,
          [before.toISOString(), Math.max(1, Math.floor(limit))],
        );
        const ids = res.rows.map((r) => String(r.id));
        if (ids.length === 0) return { ok: true, value: 0 };
        const list = JSON.stringify(ids);
        const cutoff = before.toISOString();
        // Each statement re-checks the orphan: a reference added meanwhile keeps it.
        const still = `SELECT id FROM kp_synced_blocks WHERE id IN (SELECT value FROM json_each($1))
                         AND orphaned_at IS NOT NULL AND orphaned_at < $2 AND ${unshown}`;
        await executeBatch(executor, [
          { text: `DELETE FROM kp_blocks WHERE page_id IN (SELECT 'syn:' || id FROM (${still}))`, params: [list, cutoff] },
          { text: `DELETE FROM kp_page_versions WHERE page_id IN (SELECT 'syn:' || id FROM (${still}))`, params: [list, cutoff] },
          { text: `DELETE FROM kp_page_docs WHERE page_id IN (SELECT 'syn:' || id FROM (${still}))`, params: [list, cutoff] },
          { text: `DELETE FROM kp_synced_refs WHERE synced_id IN (${still})`, params: [list, cutoff] },
          { text: `DELETE FROM kp_synced_blocks WHERE id IN (${still})`, params: [list, cutoff] },
        ]);
        return { ok: true, value: ids.length };
      } catch {
        return internal("Failed to purge synced blocks");
      }
    },
  };
}
