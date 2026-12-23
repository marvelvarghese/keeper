import type { SqlExecutor, SqlStatement } from "../d1/executor.js";
import { hideListRollups } from "./teamspaces.js";
import { executeBatch } from "../d1/executor.js";
import { parseJsonColumn } from "../json.js";
import { syncedRefStatements } from "./synced.js";
import { reminderStatements } from "./reminders.js";
import { purgeCountStatements } from "../databases/relations.js";
import type {
  AgentConnection,
  AgentConnectionAccess,
  AgentConnectionVia,
  BlockRow,
  CreateAgentConnectionInput,
  CreateFileInput,
  CreatePageInput,
  Favorite,
  LibraryPage,
  Page,
  PageCrumb,
  PageFile,
  PageFileKind,
  PageVersionSummary,
  PagedResult,
  PagesRepository,
  PagesResult,
  PositionCursor,
  Recent,
  SaveDocInput,
  StoredPageDoc,
  TimeCursor,
  UpdatePageInput,
} from "./types.js";

type Row = Record<string, unknown>;

// Every page read carries `has_children`, so a tree row knows whether to draw
// an expander without a second round trip.
const PAGE_SELECT = `SELECT p.*,
  EXISTS (
    SELECT 1 FROM kp_pages c
    WHERE c.org_id = p.org_id AND c.parent_id = p.id AND c.trashed_at IS NULL AND c.kind <> 'row'
  ) AS has_children`;

// A block-projection insert carries its rows as ONE JSON parameter read back
// with json_each, because D1 allows 100 bound parameters per statement — nine
// columns would cap a multi-row VALUES at eleven blocks.
const BLOCKS_PER_STATEMENT = 500;
const BLOCK_JSON_CHARS_PER_STATEMENT = 400_000;
// Block statements that ride in the one atomic batch with the document, the
// seq check and the version. A projection that needs more is refused
// (`too_large`): the projection is never written apart from its document.
export const BLOCK_STATEMENTS_PER_BATCH = 24;

const SEQ_GUARD_RE = /NOT NULL constraint failed: kp_page_docs\.seq/i;
// The unique position indexes of migrations 480 (pages) and 200 (favorites). SQLite names an index on
// an expression by the index, and one on plain columns by its columns.
const PAGE_POSITION_TAKEN_RE = /UNIQUE constraint failed: index 'kp_pages_org_space_parent_position_uidx'/i;
// The primary key: a page id already taken, in this organization or another
// (a client-chosen id, KN-1; a server-made one never collides).
const PAGE_ID_TAKEN_RE = /UNIQUE constraint failed: kp_pages\.id\b/i;
const FAVORITE_POSITION_TAKEN_RE =
  /UNIQUE constraint failed: kp_favorites\.org_id, kp_favorites\.user_id, kp_favorites\.position/i;

const POSITION_TAKEN: PagesResult<never> = { ok: false, error: { kind: "conflict", entity: "position" } };

function messageOf(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) {
    return String((err as { message: unknown }).message ?? "");
  }
  return "";
}

export function mapPage(row: Row): Page {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    parentId: (row.parent_id as string | null) ?? null,
    kind: row.kind as string,
    databaseId: (row.database_id as string | null) ?? null,
    title: row.title as string,
    icon: (row.icon as string | null) ?? null,
    cover: (row.cover as string | null) ?? null,
    position: row.position as string,
    createdBy: row.created_by as string,
    updatedBy: row.updated_by as string,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
    trashedAt: row.trashed_at ? new Date(row.trashed_at as string) : null,
    trashedRoot: (row.trashed_root as string | null) ?? null,
    hasChildren: Number(row.has_children ?? 0) === 1,
    teamspaceId: (row.teamspace_id as string | null) ?? null,
    ...(Number(row.holds_meeting ?? 0) === 1 ? { holdsMeeting: true } : {}),
  };
}

function mapBlock(row: Row): BlockRow {
  return {
    id: row.id as string,
    parentId: (row.parent_id as string | null) ?? null,
    position: Number(row.position),
    depth: Number(row.depth),
    type: row.type as string,
    props: parseJsonColumn<Record<string, unknown>>(row.props, {}),
    text: (row.text as string | null) ?? "",
  };
}

function mapFile(row: Row): PageFile {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    pageId: row.page_id as string,
    r2Key: row.r2_key as string,
    name: row.name as string,
    mime: row.mime as string,
    size: Number(row.size),
    kind: row.kind as PageFileKind,
    createdBy: row.created_by as string,
    createdAt: new Date(row.created_at as string),
    deletedAt: row.deleted_at ? new Date(row.deleted_at as string) : null,
  };
}

function internal(message: string): PagesResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

/** Split the projection into json_each statements bounded by rows and bytes. */
export function blockInsertStatements(orgId: string, pageId: string, blocks: BlockRow[]): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let chunk: string[] = [];
  let chars = 0;
  const flush = () => {
    if (chunk.length === 0) return;
    statements.push({
      text: `INSERT INTO kp_blocks (page_id, id, org_id, parent_id, position, depth, type, props, text)
             SELECT $1,
                    json_extract(j.value, '$.id'),
                    $2,
                    json_extract(j.value, '$.parentId'),
                    json_extract(j.value, '$.position'),
                    json_extract(j.value, '$.depth'),
                    json_extract(j.value, '$.type'),
                    json_extract(j.value, '$.props'),
                    json_extract(j.value, '$.text')
             FROM json_each($3) AS j`,
      params: [pageId, orgId, `[${chunk.join(",")}]`],
    });
    chunk = [];
    chars = 0;
  };
  for (const block of blocks) {
    const encoded = JSON.stringify({
      id: block.id,
      parentId: block.parentId,
      position: block.position,
      depth: block.depth,
      type: block.type,
      // Stored as JSON text, so it travels as a string inside the JSON row.
      props: JSON.stringify(block.props ?? {}),
      text: block.text,
    });
    if (chunk.length > 0 && (chunk.length >= BLOCKS_PER_STATEMENT || chars + encoded.length > BLOCK_JSON_CHARS_PER_STATEMENT)) {
      flush();
    }
    chunk.push(encoded);
    chars += encoded.length;
  }
  flush();
  return statements;
}

/**
 * KC-8: the rows of kp_mentions for a projection — each block's mentioned
 * people (`props.mentions`) and linked pages (`props.pageLinks`) — as
 * json_each inserts in chunks, like the blocks.
 */
export function mentionInsertStatements(orgId: string, pageId: string, blocks: BlockRow[]): SqlStatement[] {
  const rows: string[] = [];
  for (const block of blocks) {
    const props = block.props ?? {};
    for (const [kind, key] of [
      ["user", "mentions"],
      ["page", "pageLinks"],
    ] as const) {
      const ids = props[key];
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (typeof id === "string" && id.length > 0 && id.length <= 64) {
          rows.push(JSON.stringify({ b: block.id, k: kind, t: id }));
        }
      }
    }
  }
  const statements: SqlStatement[] = [];
  for (let i = 0; i < rows.length; i += BLOCKS_PER_STATEMENT) {
    statements.push({
      text: `INSERT OR IGNORE INTO kp_mentions (org_id, page_id, block_id, target_kind, target_id)
             SELECT $1, $2, json_extract(j.value, '$.b'), json_extract(j.value, '$.k'), json_extract(j.value, '$.t')
             FROM json_each($3) AS j`,
      params: [orgId, pageId, `[${rows.slice(i, i + BLOCKS_PER_STATEMENT).join(",")}]`],
    });
  }
  return statements;
}

// ── KS-1: the full-text row and the links ─────────────────────────────────

const PG_PUBLIC_RE = /^pg_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/;

/** `pg_<32 hex>` → the page's UUID, or null. */
function pageUuidOf(publicId: string): string | null {
  const m = PG_PUBLIC_RE.exec(publicId);
  return m ? `${m[1]}-${m[2]}-${m[3]}-${m[4]}-${m[5]}` : null;
}

/**
 * The page's FTS row rewritten from its title and the text of its kp_blocks
 * rows, as the batch has just left them. $1 page id, $2 org id.
 */
export function searchRowStatements(orgId: string, pageId: string): SqlStatement[] {
  return [
    {
      text: `INSERT OR IGNORE INTO kp_search_docs (page_id, org_id, links_seq)
             SELECT $1, $2, 0 WHERE EXISTS (SELECT 1 FROM kp_pages WHERE id = $1 AND org_id = $2)`,
      params: [pageId, orgId],
    },
    {
      text: `DELETE FROM kp_search_fts WHERE rowid = (SELECT rid FROM kp_search_docs WHERE page_id = $1)`,
      params: [pageId],
    },
    {
      text: `INSERT INTO kp_search_fts (rowid, org, title, body)
             SELECT d.rid, 'o' || replace(d.org_id, '-', ''), p.title,
                    COALESCE((SELECT group_concat(t, char(10)) FROM (
                      SELECT b.text AS t FROM kp_blocks b WHERE b.page_id = $1 AND b.text <> '' ORDER BY b.position
                    )), '')
             FROM kp_search_docs d JOIN kp_pages p ON p.id = d.page_id AND p.org_id = $2
             WHERE d.page_id = $1`,
      params: [pageId, orgId],
    },
  ];
}

/**
 * The page's outgoing links, from the projection: every page it links to
 * (pageLink mentions, `pageLinks`; sub-page links by URL, `linkedPages`; an
 * inline database, `databaseId`), once per block. Then `links_seq` follows
 * the document's seq.
 */
export function linkStatements(orgId: string, pageId: string, blocks: BlockRow[], fromSeq?: number): SqlStatement[] {
  const rows: string[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const props = block.props ?? {};
    const targets: unknown[] = [
      ...(Array.isArray(props.pageLinks) ? props.pageLinks : []),
      ...(Array.isArray(props.linkedPages) ? props.linkedPages : []),
      ...(block.type === "database" && typeof props.databaseId === "string" ? [props.databaseId] : []),
    ];
    for (const target of targets) {
      const uuid = typeof target === "string" ? pageUuidOf(target) : null;
      if (!uuid || uuid === pageId) continue;
      const key = `${block.id}\u0000${uuid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(JSON.stringify({ b: block.id, t: uuid }));
    }
  }
  const statements: SqlStatement[] = [{ text: `DELETE FROM kp_links WHERE source_page_id = $1`, params: [pageId] }];
  for (let i = 0; i < rows.length; i += BLOCKS_PER_STATEMENT) {
    statements.push({
      text: `INSERT OR IGNORE INTO kp_links (org_id, source_page_id, block_id, target_page_id)
             SELECT $1, $2, json_extract(j.value, '$.b'), json_extract(j.value, '$.t') FROM json_each($3) AS j`,
      params: [orgId, pageId, `[${rows.slice(i, i + BLOCKS_PER_STATEMENT).join(",")}]`],
    });
  }
  statements.push(
    fromSeq === undefined
      ? {
          text: `UPDATE kp_search_docs SET links_seq = COALESCE((SELECT seq FROM kp_page_docs WHERE page_id = $1), links_seq) WHERE page_id = $1`,
          params: [pageId],
        }
      : { text: `UPDATE kp_search_docs SET links_seq = $2 WHERE page_id = $1`, params: [pageId, fromSeq] },
  );
  return statements;
}

/**
 * KS-1 review: the links rebuilt from the document at `seq`, outside a merge.
 * The batch aborts (a NOT NULL failure, as saveDoc's guard) when the document
 * moved on since it was read, so links from an older document are never
 * marked current over a newer merge's.
 */
export function rebuildLinkStatements(orgId: string, pageId: string, blocks: BlockRow[], seq: number): SqlStatement[] {
  const [ensureRow, ...rewriteRow] = searchRowStatements(orgId, pageId);
  return [
    ensureRow!,
    {
      text: `UPDATE kp_search_docs
             SET links_seq = CASE WHEN (SELECT seq FROM kp_page_docs WHERE page_id = $1) = $2 THEN links_seq ELSE NULL END
             WHERE page_id = $1`,
      params: [pageId, seq],
    },
    ...rewriteRow,
    ...linkStatements(orgId, pageId, blocks, seq),
  ];
}

// The TRASHED subtree of a trashed page. The seed refuses a live page, so a
// purge that raced a restore deletes nothing; the walk refuses one too, so
// whatever else has gone wrong a purge can never take a page that is live.
const TRASHED_SUBTREE_ANY = `WITH RECURSIVE sub(id) AS (
  SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2 AND trashed_at IS NOT NULL
  UNION
  SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id
  WHERE p.org_id = $1 AND p.trashed_at IS NOT NULL
)`;

function mapAgentConnection(row: Row): AgentConnection {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    userId: String(row.user_id),
    name: String(row.name),
    access: String(row.access) as AgentConnectionAccess,
    rootPageId: row.root_page_id != null ? String(row.root_page_id) : null,
    via: String(row.via) as AgentConnectionVia,
    tokenHash: row.token_hash != null ? String(row.token_hash) : null,
    tokenPrefix: row.token_prefix != null ? String(row.token_prefix) : null,
    oauthClientId: row.oauth_client_id != null ? String(row.oauth_client_id) : null,
    lastUsedAt: row.last_used_at != null ? new Date(String(row.last_used_at)) : null,
    revokedAt: row.revoked_at != null ? new Date(String(row.revoked_at)) : null,
    revokedBy: row.revoked_by != null ? String(row.revoked_by) : null,
    createdAt: new Date(String(row.created_at)),
  };
}

export function createPagesRepository(executor: SqlExecutor): PagesRepository {
  async function siblingPosition(
    orgId: string,
    parentId: string | null,
    comparison: "last" | "next" | "previous",
    position?: string,
    teamspaceId?: string | null,
  ): Promise<PagesResult<string | null>> {
    try {
      let sql = `SELECT position FROM kp_pages WHERE org_id = $1 AND parent_id IS $2`;
      const params: unknown[] = [orgId, parentId];
      // KT-2: the top level is one list per section.
      if (parentId === null) {
        params.push(teamspaceId ?? null);
        sql += ` AND teamspace_id IS $${params.length}`;
      }
      if (comparison === "next") {
        params.push(position);
        sql += ` AND position > $${params.length} ORDER BY position ASC LIMIT 1`;
      } else if (comparison === "previous") {
        params.push(position);
        sql += ` AND position < $${params.length} ORDER BY position DESC LIMIT 1`;
      } else {
        sql += ` ORDER BY position DESC LIMIT 1`;
      }
      const result = await executor.execute<Row>(sql, params);
      return { ok: true, value: (result.rows[0]?.position as string | undefined) ?? null };
    } catch {
      return internal("Failed to read sibling position");
    }
  }

  const repo: PagesRepository = {
    async createPage(input: CreatePageInput): Promise<PagesResult<Page>> {
      try {
        // The parent check rides in the insert, so a parent trashed or purged
        // between the handler's read and this write leaves no orphan.
        // KS-1: and its full-text row in the same batch, so a page made with
        // a title and never edited is found by it. The row's statements
        // write nothing when the insert did not happen.
        const insert: SqlStatement = {
          text: `INSERT INTO kp_pages (id, org_id, parent_id, kind, title, icon, position, created_by, updated_by, created_at, updated_at, database_id, teamspace_id)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $9, $10,
                  CASE WHEN $3 IS NULL THEN $11 ELSE (SELECT teamspace_id FROM kp_pages WHERE org_id = $2 AND id = $3) END
           WHERE CASE WHEN $3 IS NOT NULL
                      THEN EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $3 AND trashed_at IS NULL)
                      ELSE $11 IS NULL OR EXISTS (SELECT 1 FROM kp_teamspaces WHERE org_id = $2 AND project_id = $11 AND archived_at IS NULL)
                 END
           RETURNING *`,
          params: [
            input.id,
            input.orgId,
            input.parentId,
            input.kind,
            input.title,
            input.icon,
            input.position,
            input.actor,
            input.createdAt.toISOString(),
            input.databaseId ?? null,
            input.teamspaceId ?? null,
          ],
        };
        // Without its page the rest must not land either: `json` of a word that
        // is not JSON raises, and the batch rolls back.
        const guard: SqlStatement[] = input.with?.length
          ? [{ text: `SELECT json(CASE WHEN EXISTS (SELECT 1 FROM kp_pages WHERE org_id = $1 AND id = $2) THEN '1' ELSE 'no page' END)`, params: [input.orgId, input.id] }]
          : [];
        const result = (await executeBatch(executor, [insert, ...guard, ...searchRowStatements(input.orgId, input.id), ...(input.with ?? [])]))[0]!;
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "parent" } };
        }
        return { ok: true, value: mapPage(result.rows[0]!) };
      } catch (err: unknown) {
        const message = messageOf(err);
        if (PAGE_POSITION_TAKEN_RE.test(message)) return POSITION_TAKEN;
        if (PAGE_ID_TAKEN_RE.test(message)) return { ok: false, error: { kind: "conflict", entity: "page" } };
        if (/malformed JSON/i.test(message)) return { ok: false, error: { kind: "conflict", entity: "parent" } };
        return internal("Failed to create page");
      }
    },

    async getPage(orgId, pageId): Promise<PagesResult<Page>> {
      try {
        const result = await executor.execute<Row>(
          `${PAGE_SELECT} FROM kp_pages p WHERE p.org_id = $1 AND p.id = $2`,
          [orgId, pageId],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapPage(result.rows[0]!) };
      } catch {
        return internal("Failed to get page");
      }
    },

    async listChildren(orgId, parentId, params): Promise<PagesResult<PagedResult<Page, PositionCursor>>> {
      try {
        const fetchLimit = params.limit + 1;
        // KG-33: whether the page holds a meeting. meetings-worker's table in
        // the same database, with a unique index on the page; read, never written.
        const holdsMeeting = "EXISTS (SELECT 1 FROM kg_meetings m WHERE m.page_id = p.id AND m.org_id = p.org_id)";
        let sql = `${PAGE_SELECT}${params.filedMeetings ? `, ${holdsMeeting} AS holds_meeting` : ""} FROM kp_pages p
          WHERE p.org_id = $1 AND p.parent_id IS $2 AND p.trashed_at IS NULL AND p.kind <> 'row'`;
        const values: unknown[] = [orgId, parentId, fetchLimit];
        if (params.teamspaceId !== undefined) {
          values.push(params.teamspaceId);
          sql += ` AND p.teamspace_id IS $${values.length}`;
        }
        if (params.filedMeetings && parentId === null) sql += ` AND NOT (p.teamspace_id IS NULL AND ${holdsMeeting})`;
        if (params.cursor) {
          values.push(params.cursor.position, params.cursor.id);
          sql += ` AND (p.position, p.id) > ($${values.length - 1}, $${values.length})`;
        }
        sql += ` ORDER BY p.position ASC, p.id ASC LIMIT $3`;
        const result = await executor.execute<Row>(sql, values);
        const items = result.rows.map(mapPage);
        let nextCursor: PositionCursor | null = null;
        if (items.length > params.limit) {
          items.pop();
          const last = items[items.length - 1]!;
          nextCursor = { position: last.position, id: last.id };
        }
        return { ok: true, value: { items, nextCursor } };
      } catch {
        return internal("Failed to list pages");
      }
    },

    async getAncestors(orgId, pageId): Promise<PagesResult<PageCrumb[]>> {
      try {
        const result = await executor.execute<Row>(
          `WITH RECURSIVE anc(id, parent_id, title, icon, depth) AS (
             SELECT id, parent_id, title, icon, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
             UNION ALL
             SELECT p.id, p.parent_id, p.title, p.icon, anc.depth + 1
             FROM kp_pages p JOIN anc ON p.id = anc.parent_id
             WHERE p.org_id = $1 AND anc.depth < 64
           )
           SELECT id, title, icon FROM anc WHERE depth > 0 ORDER BY depth DESC`,
          [orgId, pageId],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({
            id: row.id as string,
            title: row.title as string,
            icon: (row.icon as string | null) ?? null,
          })),
        };
      } catch {
        return internal("Failed to read ancestors");
      }
    },

    async isSelfOrDescendant(orgId, pageId, candidateId): Promise<PagesResult<boolean>> {
      try {
        // Walk UP from the candidate: cheaper than expanding the page's whole
        // subtree, and UNION (not UNION ALL) terminates even on a broken tree.
        const result = await executor.execute<Row>(
          `WITH RECURSIVE anc(id, parent_id) AS (
             SELECT id, parent_id FROM kp_pages WHERE org_id = $1 AND id = $3
             UNION
             SELECT p.id, p.parent_id FROM kp_pages p JOIN anc ON p.id = anc.parent_id WHERE p.org_id = $1
           )
           SELECT 1 AS hit FROM anc WHERE id = $2 LIMIT 1`,
          [orgId, pageId, candidateId],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to check page ancestry");
      }
    },

    lastChildPosition(orgId, parentId, teamspaceId) {
      return siblingPosition(orgId, parentId, "last", undefined, teamspaceId);
    },
    nextSiblingPosition(orgId, parentId, position, teamspaceId) {
      return siblingPosition(orgId, parentId, "next", position, teamspaceId);
    },
    previousSiblingPosition(orgId, parentId, position, teamspaceId) {
      return siblingPosition(orgId, parentId, "previous", position, teamspaceId);
    },

    async updatePage(orgId, pageId, input: UpdatePageInput): Promise<PagesResult<Page>> {
      try {
        const params: unknown[] = [orgId, pageId];
        const sets: string[] = [];
        const bind = (value: unknown): string => {
          params.push(value);
          return `$${params.length}`;
        };
        if (input.title !== undefined) sets.push(`title = ${bind(input.title)}`);
        if (input.icon !== undefined) sets.push(`icon = ${bind(input.icon)}`);
        if (input.cover !== undefined) sets.push(`cover = ${bind(input.cover)}`);
        // "Last edited" follows the page itself: its title, icon, cover and
        // (through saveDoc) its content. Dragging it elsewhere in the tree is
        // not an edit and leaves updated_at / updated_by alone.
        if (sets.length > 0) {
          sets.push(`updated_at = ${bind(input.updatedAt.toISOString())}`);
          sets.push(`updated_by = ${bind(input.actor)}`);
        }
        if (input.position !== undefined) sets.push(`position = ${bind(input.position)}`);

        let guard = "";
        for (const field of ["title", "icon", "cover"] as const) {
          if (input.was?.[field] !== undefined) guard += ` AND ${field} IS ${bind(input.was[field])}`;
        }
        if (input.parentId !== undefined) {
          const parent = bind(input.parentId);
          sets.push(`parent_id = ${parent}`);
          if (input.parentId !== null) {
            // Checked in the statement that moves, so two crossing moves
            // cannot both pass a separate read and tie the tree into a loop.
            guard += ` AND EXISTS (
                SELECT 1 FROM kp_pages np WHERE np.org_id = $1 AND np.id = ${parent} AND np.trashed_at IS NULL
              ) AND NOT EXISTS (
                WITH RECURSIVE anc(id, parent_id) AS (
                  SELECT id, parent_id FROM kp_pages WHERE org_id = $1 AND id = ${parent}
                  UNION
                  SELECT a.id, a.parent_id FROM kp_pages a JOIN anc ON a.id = anc.parent_id WHERE a.org_id = $1
                )
                SELECT 1 FROM anc WHERE id = $2
              )`;
          }
          if (input.section) {
            // KT-2: the sections are as the caller allowed them, checked here:
            // the page's own, and its new parent's (or a teamspace still in use).
            const to = bind(input.section.to);
            sets.push(`teamspace_id = ${to}`);
            guard += ` AND teamspace_id IS ${bind(input.section.from)} AND CASE WHEN ${parent} IS NOT NULL
                THEN EXISTS (SELECT 1 FROM kp_pages sp WHERE sp.org_id = $1 AND sp.id = ${parent} AND sp.teamspace_id IS ${to})
                ELSE ${to} IS NULL OR kp_pages.teamspace_id IS ${to}
                  OR EXISTS (SELECT 1 FROM kp_teamspaces ts WHERE ts.org_id = $1 AND ts.project_id = ${to} AND ts.archived_at IS NULL)
              END`;
          }
        }

        if (sets.length === 0) {
          // Nothing to write (a "move" to where the page already is).
          const current = await repo.getPage(orgId, pageId);
          if (current.ok && current.value.trashedAt) {
            return { ok: false, error: { kind: "conflict", entity: "page" } };
          }
          return current;
        }

        const update: SqlStatement = {
          text: `UPDATE kp_pages SET ${sets.join(", ")}
           WHERE org_id = $1 AND id = $2 AND trashed_at IS NULL${guard}
           RETURNING id`,
          params,
        };
        const after: SqlStatement[] = [];
        // KT-2: everything under the page follows it to its section, trashed
        // pages included, in the same batch. When the move above matched
        // nothing, the page still has its old section and so has all below it.
        if (input.section && input.section.from !== input.section.to) {
          after.push({
            text: `WITH RECURSIVE sub(id) AS (
                     SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2
                     UNION
                     SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id WHERE p.org_id = $1
                     UNION
                     SELECT r.id FROM kp_pages r JOIN sub ON r.database_id = sub.id WHERE r.org_id = $1 AND r.kind = 'row'
                   )
                   UPDATE kp_pages SET teamspace_id = (SELECT t.teamspace_id FROM kp_pages t WHERE t.org_id = $1 AND t.id = $2)
                    WHERE org_id = $1 AND id <> $2 AND id IN (SELECT id FROM sub)`,
            params: [orgId, pageId],
          });
          after.push(hideListRollups(orgId));
        }
        // KS-1: a rename rewrites the page's full-text row in the same batch.
        if (input.title !== undefined) after.push(...searchRowStatements(orgId, pageId));
        const result =
          after.length > 0
            ? (await executeBatch(executor, [update, ...after]))[0]!
            : await executor.execute<Row>(update.text, update.params);
        if ((result.rowCount ?? result.rows.length) === 0) {
          return { ok: false, error: { kind: "conflict", entity: "page" } };
        }
        return repo.getPage(orgId, pageId);
      } catch (err: unknown) {
        if (PAGE_POSITION_TAKEN_RE.test(messageOf(err))) return POSITION_TAKEN;
        return internal("Failed to update page");
      }
    },

    async trashPage(orgId, pageId, at): Promise<PagesResult<number>> {
      try {
        // Descendants already in the trash keep their own trashed_root: a page
        // someone trashed earlier does not come back with this restore.
        const result = await executor.execute<Row>(
          `WITH RECURSIVE sub(id) AS (
             SELECT id FROM kp_pages WHERE org_id = $1 AND id = $2 AND trashed_at IS NULL
             UNION
             SELECT p.id FROM kp_pages p JOIN sub ON p.parent_id = sub.id WHERE p.org_id = $1
           )
           UPDATE kp_pages SET trashed_at = $3, trashed_root = $2
           WHERE org_id = $1 AND trashed_at IS NULL AND id IN (SELECT id FROM sub)
           RETURNING id`,
          [orgId, pageId, at.toISOString()],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "conflict", entity: "page" } };
        return { ok: true, value: result.rowCount };
      } catch {
        return internal("Failed to trash page");
      }
    },

    async restorePage(orgId, rootId, moveToTop): Promise<PagesResult<number>> {
      try {
        // ONE statement, and the caller's decision is checked inside it.
        //
        // The caller read the root's parent and decided where the subtree
        // comes back: in place (the parent is live, or there is none) or at the
        // top level (the parent is gone or in the trash). That parent can be
        // trashed or restored before this write. A restore in place under a
        // parent that has since been trashed would leave live pages inside a
        // trashed subtree. So the statement restores nothing unless the parent
        // is still as the caller saw it, and the caller reads again.
        const liveParent = `EXISTS (
            SELECT 1 FROM kp_pages root JOIN kp_pages parent
              ON parent.org_id = root.org_id AND parent.id = root.parent_id
            WHERE root.org_id = $1 AND root.id = $2 AND parent.trashed_at IS NULL
          )`;
        const result = moveToTop
          ? await executor.execute<Row>(
              `UPDATE kp_pages SET
                 trashed_at = NULL,
                 trashed_root = NULL,
                 parent_id = CASE WHEN id = $2 THEN NULL ELSE parent_id END,
                 position = CASE WHEN id = $2 THEN $3 ELSE position END
               WHERE org_id = $1 AND trashed_root = $2 AND trashed_at IS NOT NULL
                 AND NOT ${liveParent}
               RETURNING id`,
              [orgId, rootId, moveToTop.position],
            )
          : await executor.execute<Row>(
              `UPDATE kp_pages SET trashed_at = NULL, trashed_root = NULL
               WHERE org_id = $1 AND trashed_root = $2 AND trashed_at IS NOT NULL
                 AND (
                   EXISTS (SELECT 1 FROM kp_pages root WHERE root.org_id = $1 AND root.id = $2 AND root.parent_id IS NULL)
                   OR ${liveParent}
                 )
               RETURNING id`,
              [orgId, rootId],
            );
        if (result.rowCount === 0) return { ok: false, error: { kind: "conflict", entity: "page" } };
        return { ok: true, value: result.rowCount };
      } catch (err: unknown) {
        if (PAGE_POSITION_TAKEN_RE.test(messageOf(err))) return POSITION_TAKEN;
        return internal("Failed to restore page");
      }
    },

    async purgePage(orgId, pageId): Promise<PagesResult<number>> {
      const result = await repo.purgePageWithFiles(orgId, pageId);
      if (!result.ok) return result;
      return { ok: true, value: result.value.purgedCount };
    },

    async purgePageWithFiles(
      orgId,
      pageId,
      trashedBefore,
    ): Promise<PagesResult<{ purgedCount: number; deletedFiles: PageFile[] }>> {
      try {
        // The daily purge (KG-30) passes its cutoff, so a root restored and
        // trashed again after it was listed is left alone. The value is an
        // ISO string made here from a Date, never input.
        const TRASHED_SUBTREE = trashedBefore
          ? TRASHED_SUBTREE_ANY.replace(
              "AND trashed_at IS NOT NULL\n  UNION",
              `AND trashed_at IS NOT NULL AND trashed_at < '${trashedBefore.toISOString()}'\n  UNION`,
            )
          : TRASHED_SUBTREE_ANY;
        const params = [orgId, pageId];
        const deletedAt = new Date().toISOString();
        // One atomic batch. The pages go last: every earlier statement finds
        // the subtree by walking kp_pages.
        // KC-6 and KC-8: a page's comments and mentions go with it.
        const dependents = [
          "kp_blocks",
          "kp_mentions",
          "kp_comments",
          "kp_inbox_items",
          "kp_page_docs",
          "kp_page_versions",
          "kp_favorites",
          "kp_recents",
          // KA-3 review: a purged row's values go too (a stale one would wait forever).
          "kp_row_values",
          "kp_row_people",
          // KR-7: a purged template is no longer listed.
          "kp_page_templates",
          // KS-9 review: a purged page's public link goes too.
          "kp_public_links",
        ];
        const statements: SqlStatement[] = dependents.map((table) => ({
          text: `${TRASHED_SUBTREE} DELETE FROM ${table} WHERE page_id IN (SELECT id FROM sub)`,
          params,
        }));
        // KT-5 review: a purged database's form links go too, or they would still be counted as public.
        statements.push({ text: `${TRASHED_SUBTREE} DELETE FROM kp_form_links WHERE org_id = $1 AND database_id IN (SELECT id FROM sub)`, params });
        // KU-4: a purged database's automations go with their runs, and a purged row's runs.
        statements.push(
          {
            text: `${TRASHED_SUBTREE} DELETE FROM kp_automation_runs WHERE row_id IN (SELECT id FROM sub) OR automation_id IN (SELECT id FROM kp_automations WHERE org_id = $1 AND database_id IN (SELECT id FROM sub))`,
            params,
          },
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_automations WHERE org_id = $1 AND database_id IN (SELECT id FROM sub)`, params },
          // KU-7: what its rows' pull requests were called.
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_github_links WHERE row_id IN (SELECT id FROM sub)`, params },
        );
        // KS-1: the full-text rows (by rowid, before their map goes) and the links.
        statements.push(
          {
            text: `${TRASHED_SUBTREE} DELETE FROM kp_search_fts WHERE rowid IN (SELECT rid FROM kp_search_docs WHERE page_id IN (SELECT id FROM sub))`,
            params,
          },
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_search_docs WHERE page_id IN (SELECT id FROM sub)`, params },
          {
            text: `${TRASHED_SUBTREE} DELETE FROM kp_links WHERE source_page_id IN (SELECT id FROM sub)
                   OR (target_page_id IN (SELECT id FROM sub) AND target_page_id NOT IN (SELECT from_row FROM kp_row_merges WHERE org_id = $1))
                   OR target_page_id IN (SELECT m.from_row FROM kp_row_merges m WHERE m.org_id = $1 AND m.into_row IN (SELECT id FROM sub) AND NOT EXISTS (SELECT 1 FROM kp_pages t WHERE t.id = m.from_row)
                     AND NOT EXISTS (SELECT 1 FROM kp_row_merges n WHERE n.from_row = m.into_row))`,
            params,
          },
        );
        // KA-2: a purged row's relation links go, both ways (trashing keeps them),
        // and the rows that keep living lose them from their counts first.
        statements.push(...purgeCountStatements(TRASHED_SUBTREE, params));
        statements.push({
          text: `${TRASHED_SUBTREE} DELETE FROM kp_row_relations WHERE org_id = $1 AND (row_id IN (SELECT id FROM sub) OR target_row_id IN (SELECT id FROM sub))`,
          params,
        });
        // KE-2: what Keeper filled, but for the mark that says the row was made: one removed for good is not made again.
        statements.push(
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_row_fills WHERE org_id = $1 AND property_id <> 'row' AND row_id IN (SELECT id FROM sub)`, params },
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_row_page_links WHERE org_id = $1 AND (row_id IN (SELECT id FROM sub) OR page_id IN (SELECT id FROM sub))`, params },
          // KE-7: what led to a row that was itself merged leads to where that one went.
          ...([["kp_row_aliases", "row_id"], ["kp_row_shares", "shared_row_id"], ["kp_row_shares", "row_id"], ["kp_row_merges", "into_row"]] as const).map(([table, column]) => ({
            text: `${TRASHED_SUBTREE} UPDATE OR IGNORE ${table} SET ${column} = (SELECT n.into_row FROM kp_row_merges n WHERE n.from_row = ${table}.${column})
                   WHERE org_id = $1 AND ${column} IN (SELECT id FROM sub) AND EXISTS (SELECT 1 FROM kp_row_merges n WHERE n.org_id = $1 AND n.from_row = ${table}.${column})`,
            params,
          })),
          // KE-7: a share ends with either row; a merge with the row that stayed.
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_row_shares WHERE org_id = $1 AND (row_id IN (SELECT id FROM sub) OR shared_row_id IN (SELECT id FROM sub))`, params },
          // One removed for good is not made again under an address it had from a merge either.
          { text: `${TRASHED_SUBTREE} INSERT INTO kp_row_fills (org_id, row_id, property_id, value_hash, filled_at) SELECT org_id, key_id, 'row', '', $3 FROM kp_row_aliases WHERE org_id = $1 AND row_id IN (SELECT id FROM sub) ON CONFLICT DO NOTHING`, params: [...params, deletedAt] },
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_row_aliases WHERE org_id = $1 AND row_id IN (SELECT id FROM sub)`, params },
          { text: `${TRASHED_SUBTREE} DELETE FROM kp_row_merges WHERE org_id = $1 AND into_row IN (SELECT id FROM sub)`, params },
        );
        // KY-1: what says a file is a picture of a recording goes with the file.
        statements.push({ text: `${TRASHED_SUBTREE} DELETE FROM kg_snapshots WHERE org_id = $1 AND file_id IN (SELECT id FROM kp_files WHERE org_id = $1 AND page_id IN (SELECT id FROM sub))`, params });
        const filesIndex = statements.length;
        statements.push({
          text: `${TRASHED_SUBTREE} UPDATE kp_files SET deleted_at = $3
                 WHERE org_id = $1 AND page_id IN (SELECT id FROM sub) AND deleted_at IS NULL
                 RETURNING *`,
          params: [orgId, pageId, deletedAt],
        });
        const keptIndex = statements.length;
        statements.push({ text: `${TRASHED_SUBTREE} SELECT DISTINCT f.r2_key FROM kp_files own JOIN kp_files f ON f.r2_key = own.r2_key AND f.org_id = $1 AND f.deleted_at IS NULL WHERE own.org_id = $1 AND own.page_id IN (SELECT id FROM sub)`, params });
        statements.push({
          text: `${TRASHED_SUBTREE} DELETE FROM kp_pages WHERE org_id = $1 AND id IN (SELECT id FROM sub) RETURNING id`,
          params,
        });
        const results = await executeBatch(executor, statements);
        const purgedCount = results[results.length - 1]?.rowCount ?? 0;
        if (purgedCount === 0) return { ok: false, error: { kind: "conflict", entity: "page" } };
        const gone = (results[filesIndex]?.rows ?? []).map(mapFile);
        // KE-7: a merged row's notes show the same file as a file of their own: what it holds stays while either is there.
        const kept = (results[keptIndex]?.rows ?? []).map((r) => String(r.r2_key));
        const deletedFiles = gone.filter((f) => !kept.includes(f.r2Key));
        return { ok: true, value: { purgedCount, deletedFiles } };
      } catch {
        return internal("Failed to purge page");
      }
    },

    async listExpiredTrash(cutoff, limit, after): Promise<PagesResult<Page[]>> {
      try {
        const result = after
          ? await executor.execute<Row>(
              `SELECT * FROM kp_pages
               WHERE trashed_at IS NOT NULL AND trashed_root = id AND trashed_at < $1
                 AND (trashed_at > $3 OR (trashed_at = $3 AND id > $4))
               ORDER BY trashed_at ASC, id ASC
               LIMIT $2`,
              [cutoff.toISOString(), limit, after.trashedAt.toISOString(), after.id],
            )
          : await executor.execute<Row>(
              `SELECT * FROM kp_pages
               WHERE trashed_at IS NOT NULL AND trashed_root = id AND trashed_at < $1
               ORDER BY trashed_at ASC, id ASC
               LIMIT $2`,
              [cutoff.toISOString(), limit],
            );
        return { ok: true, value: result.rows.map(mapPage) };
      } catch {
        return internal("Failed to list expired trash");
      }
    },

    async listTrash(orgId, params): Promise<PagesResult<PagedResult<Page, TimeCursor>>> {
      try {
        const fetchLimit = params.limit + 1;
        const values: unknown[] = [orgId, fetchLimit];
        let cte = "";
        let extra = "";
        if (params.rootPageId) {
          values.push(params.rootPageId);
          const rootIdx = values.length;
          cte = `WITH RECURSIVE sub(id) AS (
            SELECT id FROM kp_pages WHERE org_id = $1 AND id = $${rootIdx} AND trashed_at IS NULL
            UNION
            SELECT c.id FROM kp_pages c JOIN sub ON c.parent_id = sub.id WHERE c.org_id = $1
          ) `;
          extra += ` AND p.id IN (SELECT id FROM sub)`;
        }
        if (params.cursor) {
          const atIdx = values.length + 1;
          const idIdx = values.length + 2;
          extra += ` AND (p.trashed_at, p.id) < ($${atIdx}, $${idIdx})`;
          values.push(params.cursor.at, params.cursor.id);
        }
        const sql = `${cte}${PAGE_SELECT} FROM kp_pages p
          WHERE p.org_id = $1 AND p.trashed_at IS NOT NULL AND p.trashed_root = p.id${extra}
          ORDER BY p.trashed_at DESC, p.id DESC LIMIT $2`;
        const result = await executor.execute<Row>(sql, values);
        const items = result.rows.map(mapPage);
        let nextCursor: TimeCursor | null = null;
        if (items.length > params.limit) {
          items.pop();
          const last = items[items.length - 1]!;
          nextCursor = { at: last.trashedAt!.toISOString(), id: last.id };
        }
        return { ok: true, value: { items, nextCursor } };
      } catch {
        return internal("Failed to list trash");
      }
    },

    async putFavorite(input): Promise<PagesResult<{ position: string; createdAt: Date }>> {
      try {
        // A repeat keeps the first position; DO UPDATE (a no-op) rather than
        // DO NOTHING so RETURNING answers either way.
        const result = await executor.execute<Row>(
          `INSERT INTO kp_favorites (org_id, user_id, page_id, position, created_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (user_id, page_id) DO UPDATE SET position = kp_favorites.position
           RETURNING position, created_at`,
          [input.orgId, input.userId, input.pageId, input.position, input.createdAt.toISOString()],
        );
        const row = result.rows[0];
        if (!row) return internal("Failed to save favorite");
        return {
          ok: true,
          value: { position: row.position as string, createdAt: new Date(row.created_at as string) },
        };
      } catch (err: unknown) {
        if (FAVORITE_POSITION_TAKEN_RE.test(messageOf(err))) return POSITION_TAKEN;
        return internal("Failed to save favorite");
      }
    },

    async deleteFavorite(orgId, userId, pageId): Promise<PagesResult<boolean>> {
      try {
        const result = await executor.execute<Row>(
          `DELETE FROM kp_favorites WHERE org_id = $1 AND user_id = $2 AND page_id = $3 RETURNING page_id`,
          [orgId, userId, pageId],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to remove favorite");
      }
    },

    async lastFavoritePosition(orgId, userId): Promise<PagesResult<string | null>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT position FROM kp_favorites WHERE org_id = $1 AND user_id = $2 ORDER BY position DESC LIMIT 1`,
          [orgId, userId],
        );
        return { ok: true, value: (result.rows[0]?.position as string | undefined) ?? null };
      } catch {
        return internal("Failed to read favorites");
      }
    },

    async listFavorites(orgId, userId, rootPageId): Promise<PagesResult<Favorite[]>> {
      try {
        const values: unknown[] = [orgId, userId];
        let cte = "";
        let extra = "";
        if (rootPageId) {
          values.push(rootPageId);
          cte = `WITH RECURSIVE sub(id) AS (
            SELECT id FROM kp_pages WHERE org_id = $1 AND id = $3 AND trashed_at IS NULL
            UNION
            SELECT c.id FROM kp_pages c JOIN sub ON c.parent_id = sub.id WHERE c.org_id = $1
          ) `;
          extra = ` AND p.id IN (SELECT id FROM sub)`;
        }
        const result = await executor.execute<Row>(
          `${cte}${PAGE_SELECT}, f.position AS favorite_position, f.created_at AS favorite_created_at
           FROM kp_favorites f JOIN kp_pages p ON p.id = f.page_id AND p.org_id = f.org_id
           WHERE f.org_id = $1 AND f.user_id = $2 AND p.trashed_at IS NULL${extra}
           ORDER BY f.position ASC, f.page_id ASC
           LIMIT 500`,
          values,
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({
            page: mapPage(row),
            position: row.favorite_position as string,
            createdAt: new Date(row.favorite_created_at as string),
          })),
        };
      } catch {
        return internal("Failed to list favorites");
      }
    },

    async touchRecent(orgId, userId, pageId, at): Promise<PagesResult<true>> {
      try {
        await executor.execute(
          `INSERT INTO kp_recents (org_id, user_id, page_id, visited_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, page_id) DO UPDATE SET visited_at = excluded.visited_at`,
          [orgId, userId, pageId, at.toISOString()],
        );
        return { ok: true, value: true };
      } catch {
        return internal("Failed to record visit");
      }
    },

    async listRecents(orgId, userId, limit, rootPageId): Promise<PagesResult<Recent[]>> {
      try {
        const values: unknown[] = [orgId, userId, limit];
        let cte = "";
        let extra = "";
        if (rootPageId) {
          values.push(rootPageId);
          cte = `WITH RECURSIVE sub(id) AS (
            SELECT id FROM kp_pages WHERE org_id = $1 AND id = $4 AND trashed_at IS NULL
            UNION
            SELECT c.id FROM kp_pages c JOIN sub ON c.parent_id = sub.id WHERE c.org_id = $1
          ) `;
          extra = ` AND p.id IN (SELECT id FROM sub)`;
        }
        const result = await executor.execute<Row>(
          `${cte}${PAGE_SELECT}, r.visited_at AS recent_visited_at
           FROM kp_recents r JOIN kp_pages p ON p.id = r.page_id AND p.org_id = r.org_id
           WHERE r.org_id = $1 AND r.user_id = $2 AND p.trashed_at IS NULL${extra}
           ORDER BY r.visited_at DESC, r.page_id DESC
           LIMIT $3`,
          values,
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({
            page: mapPage(row),
            visitedAt: new Date(row.recent_visited_at as string),
          })),
        };
      } catch {
        return internal("Failed to list recents");
      }
    },

    async isPageInSubtree(orgId, rootPageId, targetPageId): Promise<PagesResult<boolean>> {
      try {
        const result = await executor.execute<Row>(
          `WITH RECURSIVE anc(id, parent_id, trashed_at) AS (
             SELECT id, parent_id, trashed_at FROM kp_pages WHERE org_id = $1 AND id = $3
             UNION
             SELECT p.id, p.parent_id, p.trashed_at FROM kp_pages p JOIN anc ON p.id = anc.parent_id
             WHERE p.org_id = $1
           )
           SELECT 1 AS hit FROM anc WHERE id = $2 AND trashed_at IS NULL LIMIT 1`,
          [orgId, rootPageId, targetPageId],
        );
        return { ok: true, value: result.rowCount > 0 };
      } catch {
        return internal("Failed to check page ancestry");
      }
    },

    async listLibrary(orgId, opts): Promise<PagesResult<LibraryPage[]>> {
      try {
        const values: unknown[] = [orgId];
        const param = (value: unknown) => {
          values.push(value);
          return "$" + values.length;
        };
        let ctes = `WITH RECURSIVE tops(id, root_id) AS (
            SELECT id, id FROM kp_pages WHERE org_id = $1 AND parent_id IS NULL AND trashed_at IS NULL
            UNION ALL
            SELECT c.id, tops.root_id FROM kp_pages c JOIN tops ON c.parent_id = tops.id
            WHERE c.org_id = $1 AND c.trashed_at IS NULL
          )`;
        const where: string[] = ["p.org_id = $1", "p.kind IN ('page', 'database')"];
        if (opts.confinedTo) {
          const root = param(opts.confinedTo);
          ctes += `, sub(id) AS (
            SELECT id FROM kp_pages WHERE org_id = $1 AND id = ${root} AND trashed_at IS NULL
            UNION
            SELECT c.id FROM kp_pages c JOIN sub ON c.parent_id = sub.id WHERE c.org_id = $1
          )`;
          where.push("p.id IN (SELECT id FROM sub)");
        }
        if (opts.createdBy) where.push(`p.created_by = ${param(opts.createdBy)}`);
        if (opts.rootId) where.push(`t.root_id = ${param(opts.rootId)}`);
        const byTitle = opts.sort === "title";
        const key = byTitle ? "LOWER(p.title)" : "p.updated_at";
        if (opts.after) {
          const k = param(opts.after.key);
          const id = param(opts.after.id);
          where.push(
            byTitle
              ? `(${key} > ${k} OR (${key} = ${k} AND p.id > ${id}))`
              : `(${key} < ${k} OR (${key} = ${k} AND p.id < ${id}))`,
          );
        }
        const order = byTitle ? `${key} ASC, p.id ASC` : `${key} DESC, p.id DESC`;
        const limit = param(opts.limit);
        const result = await executor.execute<Row>(
          `${ctes} ${PAGE_SELECT}, t.root_id AS root_id, r.title AS root_title, ${key} AS sort_key
           FROM kp_pages p JOIN tops t ON t.id = p.id JOIN kp_pages r ON r.id = t.root_id AND r.org_id = p.org_id
           WHERE ${where.join(" AND ")}
           ORDER BY ${order}
           LIMIT ${limit}`,
          values,
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({
            ...mapPage(row),
            rootId: row.root_id as string,
            rootTitle: row.root_title as string,
            sortKey: String(row.sort_key ?? ""),
          })),
        };
      } catch {
        return internal("Failed to list the library");
      }
    },

    async searchPagesByTitle(orgId, query, opts): Promise<PagesResult<Page[]>> {
      try {
        const escaped = query.toLowerCase().replace(/[\\%_]/g, "\\$&");
        const pattern = `%${escaped}%`;
        const values: unknown[] = [orgId, pattern, opts.limit];
        let cte = "";
        let extra = "";
        if (opts.rootPageId) {
          values.push(opts.rootPageId);
          cte = `WITH RECURSIVE sub(id) AS (
            SELECT id FROM kp_pages WHERE org_id = $1 AND id = $4 AND trashed_at IS NULL
            UNION
            SELECT c.id FROM kp_pages c JOIN sub ON c.parent_id = sub.id WHERE c.org_id = $1
          ) `;
          extra = ` AND p.id IN (SELECT id FROM sub)`;
        }
        const result = await executor.execute<Row>(
          `${cte}${PAGE_SELECT} FROM kp_pages p
           WHERE p.org_id = $1 AND p.trashed_at IS NULL AND LOWER(p.title) LIKE $2 ESCAPE '\\'${extra}
           ORDER BY p.updated_at DESC, p.id DESC
           LIMIT $3`,
          values,
        );
        return { ok: true, value: result.rows.map(mapPage) };
      } catch {
        return internal("Failed to search pages");
      }
    },

    async getPageDoc(orgId, pageId): Promise<PagesResult<StoredPageDoc>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT p.id, p.trashed_at, p.updated_by, d.state_b64, d.seq, d.schema_version
           FROM kp_pages p LEFT JOIN kp_page_docs d ON d.page_id = p.id AND d.org_id = p.org_id
           WHERE p.org_id = $1 AND p.id = $2`,
          [orgId, pageId],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return {
          ok: true,
          value: {
            page: {
              id: row.id as string,
              trashedAt: row.trashed_at ? new Date(row.trashed_at as string) : null,
              updatedBy: row.updated_by as string,
            },
            stateB64: (row.state_b64 as string | null) ?? null,
            seq: row.seq === null || row.seq === undefined ? 0 : Number(row.seq),
            schemaVersion:
              row.schema_version === null || row.schema_version === undefined ? 1 : Number(row.schema_version),
          },
        };
      } catch {
        return internal("Failed to read page document");
      }
    },

    async saveDoc(
      input: SaveDocInput,
    ): Promise<PagesResult<{ seq: number; mentionItems?: Array<{ id: string; userId: string; blockId: string }> }>> {
      // The projection is written with its document or not at all. One that
      // would not fit the batch is refused before anything is written.
      const blockInserts = blockInsertStatements(input.orgId, input.pageId, input.blocks);
      if (blockInserts.length > BLOCK_STATEMENTS_PER_BATCH) {
        return { ok: false, error: { kind: "too_large" } };
      }

      const now = input.now.toISOString();
      const statements: SqlStatement[] = [
        // THE OPTIMISTIC CHECK, and the reason kp_page_docs.seq is NOT NULL.
        //
        // D1 has no interactive transaction, only an atomic batch whose
        // statements are fixed up front. A plain `UPDATE … WHERE seq = ?` that
        // matched nothing would not stop the statements after it, and a stale
        // projection would overwrite a newer one. So a lost race is turned into
        // a constraint failure, which aborts the whole batch:
        //   • the page is gone or trashed  → the inserted seq is NULL;
        //   • the stored seq moved on      → the updated seq is NULL.
        // Either way: "NOT NULL constraint failed: kp_page_docs.seq", nothing
        // is written, and the caller re-reads and merges again.
        {
          //
          // The schema version only rises (KB-1): MAX of the stored one and the
          // writer's. A writer that names none leaves it as it is (1 for a new
          // document).
          text: `INSERT INTO kp_page_docs (page_id, org_id, state_b64, seq, updated_at, schema_version)
                 VALUES (
                   $1, $2, $3,
                   (SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $1 AND trashed_at IS NULL),
                   $4,
                   COALESCE($6, 1)
                 )
                 ON CONFLICT (page_id) DO UPDATE SET
                   state_b64 = excluded.state_b64,
                   updated_at = excluded.updated_at,
                   schema_version = MAX(kp_page_docs.schema_version, COALESCE($6, kp_page_docs.schema_version)),
                   -- Same organization too: a document row is never taken over across workspaces.
                   seq = CASE WHEN kp_page_docs.seq = $5 AND kp_page_docs.org_id = $2 THEN kp_page_docs.seq + 1 ELSE NULL END
                 RETURNING seq`,
          params: [
            input.pageId,
            input.orgId,
            input.stateB64,
            now,
            input.expectedSeq,
            input.schemaVersion ?? null,
          ],
        },
        {
          text: `UPDATE kp_pages SET updated_at = $3, updated_by = $4 WHERE org_id = $1 AND id = $2`,
          params: [input.orgId, input.pageId, now, input.actor],
        },
      ];

      let beforeIndex = -1;
      if (input.version) {
        if (input.version.beforeVersion) {
          const bv = input.version.beforeVersion;
          statements.push({
            text: `INSERT INTO kp_page_versions (id, page_id, org_id, actor, actor_type, reason, state_b64, created_at)
                   SELECT $1, $2, $3, $4, $5, 'autosave', $6, $7
                   WHERE NOT EXISTS (
                     SELECT 1 FROM kp_page_versions
                     WHERE id = (
                       SELECT id FROM kp_page_versions
                       WHERE page_id = $2
                       ORDER BY created_at DESC, id DESC
                       LIMIT 1
                     ) AND state_b64 = $6
                   )`,
            params: [
              bv.id,
              input.pageId,
              input.orgId,
              bv.actor,
              bv.actorType,
              bv.stateB64,
              bv.createdAt.toISOString(),
            ],
          });
          // KH-4: the one there was, when it held that state already.
          beforeIndex = statements.length;
          statements.push({
            text: `SELECT id FROM kp_page_versions WHERE page_id = $1 AND org_id = $2 AND state_b64 = $3 ORDER BY created_at DESC, id DESC LIMIT 1`,
            params: [input.pageId, input.orgId, bv.stateB64],
          });
        }
        const versionParams: unknown[] = [
          input.version.id,
          input.pageId,
          input.orgId,
          input.actor,
          input.actorType,
          input.version.reason,
          input.stateB64,
          now,
        ];
        let condition = "";
        if (input.version.continueWithin) {
          // KC-13: the newest version, if it is this actor's autosave from the
          // current stretch of typing, moves forward to this state and time.
          // The insert below then finds it and writes nothing.
          statements.push({
            text: `UPDATE kp_page_versions SET state_b64 = $1, created_at = $2
                   WHERE id = (
                     SELECT id FROM kp_page_versions WHERE page_id = $3
                     ORDER BY created_at DESC, id DESC LIMIT 1
                   ) AND reason = 'autosave' AND actor = $4 AND created_at >= $5`,
            params: [input.stateB64, now, input.pageId, input.actor, input.version.continueWithin.toISOString()],
          });
          versionParams.push(input.version.continueWithin.toISOString());
          condition = ` WHERE NOT EXISTS (
            SELECT 1 FROM kp_page_versions
            WHERE id = (SELECT id FROM kp_page_versions WHERE page_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1)
              AND reason = 'autosave' AND actor = $4 AND created_at >= $9
          )`;
        } else if (input.version.unlessSameAsNewest) {
          // KC-13: a saved checkpoint, unless nothing changed since the newest one.
          condition = ` WHERE NOT EXISTS (
            SELECT 1 FROM kp_page_versions
            WHERE id = (SELECT id FROM kp_page_versions WHERE page_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1)
              AND state_b64 = $7
          )`;
        } else if (input.version.unlessNewerThan) {
          // Decided inside the batch, so two racing merges cannot both see
          // "no recent version" and each write one. `>=`: a version exactly at
          // the cutoff is not yet OLDER than the interval.
          versionParams.push(input.version.unlessNewerThan.toISOString());
          condition = ` WHERE NOT EXISTS (
            SELECT 1 FROM kp_page_versions WHERE page_id = $2 AND created_at >= $9
          )`;
        }
        // `via` (migration 240) is named only when set, so every other write
        // keeps the statement it had before the column existed.
        let viaColumn = "";
        let viaValue = "";
        if (input.version.via !== undefined) {
          versionParams.push(input.version.via);
          viaColumn = ", via";
          viaValue = `, $${versionParams.length}`;
        }
        statements.push({
          text: `INSERT INTO kp_page_versions (id, page_id, org_id, actor, actor_type, reason, state_b64, created_at${viaColumn})
                 SELECT $1, $2, $3, $4, $5, $6, $7, $8${viaValue}${condition}`,
          params: versionParams,
        });
        // Retention, in the batch that may have added a row: keep the newest
        // `keep` versions of this page. The subquery walks
        // kp_page_versions_page_created_idx in its own order and never touches
        // the table; rows fall out by primary key.
        statements.push({
          text: `DELETE FROM kp_page_versions
                 WHERE org_id = $2 AND id IN (
                   SELECT id FROM kp_page_versions WHERE page_id = $1
                   ORDER BY created_at DESC, id DESC
                   LIMIT -1 OFFSET $3
                 )`,
          params: [input.pageId, input.orgId, Math.max(1, Math.floor(input.version.keep))],
        });
      }

      statements.push({
        text: `DELETE FROM kp_blocks WHERE page_id = $1`,
        params: [input.pageId],
      });

      statements.push(...blockInserts);
      // KC-9: an inbox item for each person newly mentioned in a block, decided
      // against kp_mentions as stored before this merge (so before the rebuild
      // below), and at most once per person, block and day.
      let inboxIndex = -1;
      if (input.mentionInbox && input.mentionInbox.length > 0) {
        inboxIndex = statements.length;
        const at = input.now.toISOString();
        const dayAgo = new Date(input.now.getTime() - 24 * 60 * 60 * 1000).toISOString();
        statements.push({
          text: `INSERT INTO kp_inbox_items (id, org_id, user_id, kind, page_id, block_id, actor, actor_type, created_at)
                 SELECT json_extract(j.value, '$.id'), $1, json_extract(j.value, '$.userId'), 'mention', $2,
                        json_extract(j.value, '$.blockId'), $3, $4, $5
                 FROM json_each($6) AS j
                 WHERE NOT EXISTS (
                   SELECT 1 FROM kp_mentions m
                   WHERE m.page_id = $2 AND m.org_id = $1 AND m.target_kind = 'user'
                     AND m.block_id = json_extract(j.value, '$.blockId')
                     AND m.target_id = json_extract(j.value, '$.userId')
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM kp_inbox_items i
                   WHERE i.page_id = $2 AND i.kind = 'mention'
                     AND i.user_id = json_extract(j.value, '$.userId')
                     AND i.created_at >= $7
                 )
                 RETURNING id, user_id, block_id`,
          params: [input.orgId, input.pageId, input.actor, input.actorType, at, JSON.stringify(input.mentionInbox), dayAgo],
        });
      }
      // KC-8: kp_mentions is rebuilt with kp_blocks, from the same projection.
      // At most a few statements: one row per mention, 500 rows a statement.
      statements.push(
        { text: `DELETE FROM kp_mentions WHERE page_id = $1 AND org_id = $2`, params: [input.pageId, input.orgId] },
        ...mentionInsertStatements(input.orgId, input.pageId, input.blocks),
      );
      // KS-1: the full-text row and the links, from the same projection, after
      // the document (whose seq links_seq takes) and the blocks.
      statements.push(...searchRowStatements(input.orgId, input.pageId), ...linkStatements(input.orgId, input.pageId, input.blocks));
      // KB-4: the synced blocks the page shows, from the same projection.
      if (input.syncedRefs) statements.push(...syncedRefStatements(input.orgId, input.pageId, input.syncedRefs, input.now));
      // KB-7: the page's reminders, from the same projection.
      if (input.reminders) statements.push(...reminderStatements(input.orgId, input.pageId, input.actor, input.reminders, input.now));

      try {
        const results = await executeBatch(executor, statements);
        const row = results[0]?.rows[0];
        if (!row || row.seq === null || row.seq === undefined) {
          return internal("Failed to save page document");
        }
        // KC-10: the inbox items the batch really wrote, for their emails.
        const written = inboxIndex >= 0 ? (results[inboxIndex]?.rows ?? []) : [];
        return {
          ok: true,
          value: {
            seq: Number(row.seq),
            ...(beforeIndex >= 0 ? { beforeVersionId: (results[beforeIndex]?.rows[0]?.id as string | undefined) ?? null } : {}),
            mentionItems: written.map((r) => ({ id: String(r.id), userId: String(r.user_id), blockId: String(r.block_id) })),
          },
        };
      } catch (err: unknown) {
        if (SEQ_GUARD_RE.test(messageOf(err))) {
          return { ok: false, error: { kind: "conflict", entity: "page_doc" } };
        }
        return internal("Failed to save page document");
      }
    },

    async searchPages(orgId, match, limit, offset, teamspaceId = null, { onlyMeetings = false, onlyPlainPages = false } = {}) {
      try {
        const result = await executor.execute<Row>(
          `SELECT p.*, snippet(kp_search_fts, 2, char(57344), char(57345), '…', 12) AS search_snippet
           FROM kp_search_fts f
           JOIN kp_search_docs d ON d.rid = f.rowid AND d.org_id = $1
           JOIN kp_pages p ON p.id = d.page_id AND p.org_id = $1 AND p.trashed_at IS NULL
           WHERE kp_search_fts MATCH $2 AND ($5 IS NULL OR p.teamspace_id = $5)
             AND ($6 = 0 OR EXISTS (SELECT 1 FROM kg_meetings m WHERE m.page_id = p.id AND m.org_id = $1))
             AND ($7 = 0 OR p.kind = 'page')
           ORDER BY bm25(kp_search_fts, 0.0, 5.0, 1.0), p.id
           LIMIT $3 OFFSET $4`,
          [orgId, match, limit, offset, teamspaceId, onlyMeetings ? 1 : 0, onlyPlainPages ? 1 : 0],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({ page: mapPage(row), snippet: String(row.search_snippet ?? "") })),
        };
      } catch {
        return internal("Failed to search pages");
      }
    },

    async firstBlockContaining(orgId, pageId, word) {
      try {
        const result = await executor.execute<Row>(
          `SELECT id FROM kp_blocks WHERE page_id = $1 AND org_id = $2 AND instr(lower(text), lower($3)) > 0 ORDER BY position LIMIT 1`,
          [pageId, orgId, word],
        );
        return { ok: true, value: result.rows[0] ? String(result.rows[0].id) : null };
      } catch {
        return internal("Failed to read blocks");
      }
    },

    async listBacklinks(orgId, pageId, limit) {
      try {
        const result = await executor.execute<Row>(
          `SELECT p.* FROM kp_pages p
           WHERE p.org_id = $1 AND p.trashed_at IS NULL AND p.id <> $2
             AND p.id IN (SELECT l.source_page_id FROM kp_links l WHERE l.target_page_id = $2 AND l.org_id = $1)
           ORDER BY p.updated_at DESC, p.id
           LIMIT $3`,
          [orgId, pageId, limit],
        );
        return { ok: true, value: result.rows.map(mapPage) };
      } catch {
        return internal("Failed to list backlinks");
      }
    },

    async listPageVersions(orgId, pageId, limit, before): Promise<PagesResult<PageVersionSummary[]>> {
      try {
        const params: unknown[] = [orgId, pageId, Math.max(1, Math.floor(limit))];
        let older = "";
        if (before) {
          params.push(before.createdAt, before.id);
          older = "AND (created_at < $4 OR (created_at = $4 AND id < $5))";
        }
        const result = await executor.execute<Row>(
          `SELECT id, actor, actor_type, reason, via, created_at FROM kp_page_versions
           WHERE org_id = $1 AND page_id = $2 ${older}
           ORDER BY created_at DESC, id DESC
           LIMIT $3`,
          params,
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({
            id: String(row.id),
            actor: String(row.actor),
            actorType: String(row.actor_type),
            reason: String(row.reason),
            via: row.via != null ? String(row.via) : null,
            createdAt: new Date(String(row.created_at)),
          })),
        };
      } catch {
        return internal("Failed to list page versions");
      }
    },

    async listUserMentions(orgId, pageId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT block_id, target_id FROM kp_mentions WHERE org_id = $1 AND page_id = $2 AND target_kind = 'user'`,
          [orgId, pageId],
        );
        return {
          ok: true,
          value: result.rows.map((row) => ({ blockId: String(row.block_id), userId: String(row.target_id) })),
        };
      } catch {
        return internal("Failed to read mentions");
      }
    },

    async getPageVersion(orgId, pageId, versionId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT id, actor, actor_type, reason, via, created_at, state_b64 FROM kp_page_versions
           WHERE org_id = $1 AND page_id = $2 AND id = $3`,
          [orgId, pageId, versionId],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return {
          ok: true,
          value: {
            id: String(row.id),
            actor: String(row.actor),
            actorType: String(row.actor_type),
            reason: String(row.reason),
            via: row.via != null ? String(row.via) : null,
            createdAt: new Date(String(row.created_at)),
            stateB64: String(row.state_b64),
          },
        };
      } catch {
        return internal("Failed to read page version");
      }
    },

    async listBlocks(orgId, pageId): Promise<PagesResult<{ blocks: BlockRow[]; seq: number }>> {
      try {
        // One batch, so one snapshot: a merge that lands between two separate
        // reads could pair the rows of one seq with the number of another.
        const params = [pageId, orgId];
        const [blocks, doc] = await executeBatch(executor, [
          {
            text: `SELECT id, parent_id, position, depth, type, props, text
                   FROM kp_blocks WHERE page_id = $1 AND org_id = $2
                   ORDER BY position ASC`,
            params,
          },
          { text: `SELECT seq FROM kp_page_docs WHERE page_id = $1 AND org_id = $2`, params },
        ]);
        const seqRow = doc?.rows[0];
        return {
          ok: true,
          value: {
            blocks: (blocks?.rows ?? []).map(mapBlock),
            seq: seqRow ? Number(seqRow.seq) : 0,
          },
        };
      } catch {
        return internal("Failed to list blocks");
      }
    },

    async createFile(input: CreateFileInput): Promise<PagesResult<PageFile>> {
      try {
        const result = await executor.execute<Row>(
          `INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by, created_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
           WHERE EXISTS (
             SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $3 AND trashed_at IS NULL
           )
           RETURNING *`,
          [
            input.id,
            input.orgId,
            input.pageId,
            input.r2Key,
            input.name,
            input.mime,
            input.size,
            input.kind,
            input.actor,
            input.createdAt.toISOString(),
          ],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "page" } };
        }
        return { ok: true, value: mapFile(result.rows[0]!) };
      } catch {
        return internal("Failed to create file");
      }
    },

    async getFile(orgId, fileId): Promise<PagesResult<PageFile>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kp_files WHERE org_id = $1 AND id = $2 AND deleted_at IS NULL`,
          [orgId, fileId],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapFile(result.rows[0]!) };
      } catch {
        return internal("Failed to get file");
      }
    },

    async getFileById(fileId): Promise<PagesResult<PageFile>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kp_files WHERE id = $1 AND deleted_at IS NULL`,
          [fileId],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapFile(result.rows[0]!) };
      } catch {
        return internal("Failed to get file");
      }
    },

    async deleteFiles(orgId, fileIds, at): Promise<PagesResult<string[]>> {
      // One JSON parameter: D1 binds at most 100.
      const params = [orgId, JSON.stringify(fileIds)];
      const these = `org_id = $1 AND id IN (SELECT value FROM json_each($2))`;
      try {
        const results = await executeBatch(executor, [
          { text: `UPDATE kp_files SET deleted_at = $3 WHERE ${these} AND deleted_at IS NULL`, params: [...params, at.toISOString()] },
          // Also of one marked before: its bytes may still be there. Never those a copy shows too.
          {
            text: `SELECT DISTINCT own.r2_key FROM kp_files own WHERE own.org_id = $1 AND own.id IN (SELECT value FROM json_each($2))
                   AND NOT EXISTS (SELECT 1 FROM kp_files f WHERE f.org_id = $1 AND f.r2_key = own.r2_key AND f.deleted_at IS NULL)`,
            params,
          },
          { text: `SELECT value AS id FROM json_each($2) WHERE NOT EXISTS (SELECT 1 FROM kp_files WHERE id = value) AND $1 <> ''`, params },
        ]);
        // One without a row was cut off after its bytes were stored: they are where its id says.
        const bare = (results[2]?.rows ?? []).map((row) => `files/${orgId}/${String(row.id)}`);
        return { ok: true, value: [...(results[1]?.rows ?? []).map((row) => String(row.r2_key)), ...bare] };
      } catch {
        return internal("Failed to delete files");
      }
    },

    async listActiveFilesForTrashedSubtree(orgId, pageId): Promise<PagesResult<PageFile[]>> {
      try {
        const result = await executor.execute<Row>(
          `${TRASHED_SUBTREE_ANY}
           SELECT f.* FROM kp_files f
           WHERE f.org_id = $1 AND f.page_id IN (SELECT id FROM sub) AND f.deleted_at IS NULL`,
          [orgId, pageId],
        );
        return { ok: true, value: result.rows.map(mapFile) };
      } catch {
        return internal("Failed to list files for trashed subtree");
      }
    },

    async createAgentConnection(input: CreateAgentConnectionInput): Promise<PagesResult<AgentConnection>> {
      try {
        const params = [
          input.id,
          input.orgId,
          input.userId,
          input.name,
          input.access,
          input.rootPageId,
          input.via,
          input.tokenHash,
          input.tokenPrefix,
          input.oauthClientId,
          input.createdAt.toISOString(),
        ];
        const sql =
          input.rootPageId !== null
            ? `INSERT INTO kp_agent_connections (
                 id, org_id, user_id, name, access, root_page_id, via,
                 token_hash, token_prefix, oauth_client_id, created_at
               )
               SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
               WHERE EXISTS (
                 SELECT 1 FROM kp_pages WHERE org_id = $2 AND id = $6 AND trashed_at IS NULL
               )
               RETURNING *`
            : `INSERT INTO kp_agent_connections (
                 id, org_id, user_id, name, access, root_page_id, via,
                 token_hash, token_prefix, oauth_client_id, created_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
               RETURNING *`;
        const result = await executor.execute<Row>(sql, params);
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "page" } };
        }
        return { ok: true, value: mapAgentConnection(result.rows[0]!) };
      } catch {
        return internal("Failed to create agent connection");
      }
    },

    async getAgentConnection(orgId, connectionId): Promise<PagesResult<AgentConnection>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kp_agent_connections
           WHERE org_id = $1 AND id = $2 AND revoked_at IS NULL`,
          [orgId, connectionId],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapAgentConnection(result.rows[0]!) };
      } catch {
        return internal("Failed to get agent connection");
      }
    },

    async getAgentConnectionById(connectionId): Promise<PagesResult<AgentConnection>> {
      try {
        const result = await executor.execute<Row>(
          `SELECT * FROM kp_agent_connections WHERE id = $1`,
          [connectionId],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapAgentConnection(result.rows[0]!) };
      } catch {
        return internal("Failed to get agent connection");
      }
    },

    async listAgentConnections(orgId, opts): Promise<PagesResult<AgentConnection[]>> {
      try {
        const result = opts?.userId
          ? await executor.execute<Row>(
              `SELECT * FROM kp_agent_connections
               WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL
               ORDER BY created_at DESC, id DESC`,
              [orgId, opts.userId],
            )
          : await executor.execute<Row>(
              `SELECT * FROM kp_agent_connections
               WHERE org_id = $1${opts?.revoked ? "" : " AND revoked_at IS NULL"}
               ORDER BY created_at DESC, id DESC`,
              [orgId],
            );
        return { ok: true, value: result.rows.map(mapAgentConnection) };
      } catch {
        return internal("Failed to list agent connections");
      }
    },

    async revokeAgentConnection(orgId, connectionId, revokedBy, at): Promise<PagesResult<AgentConnection>> {
      try {
        const result = await executor.execute<Row>(
          `UPDATE kp_agent_connections
           SET revoked_at = $4, revoked_by = $3
           WHERE org_id = $1 AND id = $2 AND revoked_at IS NULL
           RETURNING *`,
          [orgId, connectionId, revokedBy, at.toISOString()],
        );
        if (result.rowCount === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: mapAgentConnection(result.rows[0]!) };
      } catch {
        return internal("Failed to revoke agent connection");
      }
    },

    async touchAgentConnectionLastUsed(connectionId, at): Promise<PagesResult<true>> {
      try {
        const cutoff = new Date(at.getTime() - 60_000).toISOString();
        await executor.execute(
          `UPDATE kp_agent_connections
           SET last_used_at = $2
           WHERE id = $1 AND revoked_at IS NULL AND (last_used_at IS NULL OR last_used_at < $3)`,
          [connectionId, at.toISOString(), cutoff],
        );
        return { ok: true, value: true };
      } catch {
        return internal("Failed to touch agent connection");
      }
    },
  };

  return repo;
}
