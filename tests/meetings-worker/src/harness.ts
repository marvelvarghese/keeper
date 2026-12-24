// Test harness for meetings-worker.
//
// Runs the worker's real router and repository against a real SQLite engine
// (`node:sqlite`, the engine family D1 runs) with every migration applied
// through the migration runner's own statement splitter — the way
// tests/pages-worker does. membership-worker and policy-worker are fetchers;
// the policy one evaluates the REAL policy engine. pages-worker is a stub that
// records every call and keeps `kp_pages` the way the real one would for the
// three calls meetings-worker makes (create, read, trash).

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AuthorizationRequest } from "@saas/contracts/policy";
import type { D1Binding } from "@saas/db/d1";
import { asUuid, type Uuid } from "@saas/db/ids";
import { D1ApiAdapter } from "@saas/db/runner";
import { authorize } from "@saas/policy-engine";
import type { AudioStore } from "@meetings-worker/audio/store";
import type { Env } from "@meetings-worker/env";
import { route } from "@meetings-worker/router";
import { createFakeTranscriber } from "@meetings-worker/stt/fake";
import type { Transcriber } from "@meetings-worker/stt/transcriber";
import { createFakeNotesModel, type FakeNotesModel } from "@meetings-worker/llm/fake";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

export const ORG_A = asUuid("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
export const ORG_A_PUBLIC = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
export const ORG_B = asUuid("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
export const ORG_B_PUBLIC = "org_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";

export interface Actor {
  subjectId: string;
  subjectType: string;
}

export const OWNER: Actor = { subjectId: "usr_00000000000000000000000000000001", subjectType: "user" };
export const BUILDER: Actor = { subjectId: "usr_00000000000000000000000000000002", subjectType: "user" };
export const VIEWER: Actor = { subjectId: "usr_00000000000000000000000000000003", subjectType: "user" };
/** KG-8: an admin manages meeting templates as an owner does. */
export const ADMIN: Actor = { subjectId: "usr_00000000000000000000000000000004", subjectType: "user" };
/** A member of organization B only. */
export const OUTSIDER: Actor = { subjectId: "usr_00000000000000000000000000000005", subjectType: "user" };

/** subject id → organization UUID → role. */
const MEMBERSHIPS: Record<string, Record<string, string>> = {
  [OWNER.subjectId]: { [ORG_A]: "owner" },
  [BUILDER.subjectId]: { [ORG_A]: "builder" },
  [VIEWER.subjectId]: { [ORG_A]: "viewer" },
  [ADMIN.subjectId]: { [ORG_A]: "admin" },
  [OUTSIDER.subjectId]: { [ORG_B]: "owner" },
};

// ── D1 over node:sqlite ──────────────────────────────────────

export interface TestDatabase {
  db: DatabaseSync;
  binding: D1Binding;
  /** Runs before every statement reaches the engine; throw to make it fail. */
  intercept: ((query: string) => void) | null;
  count(table: string, where?: string): number;
  close(): void;
}

function migrationDirs(): string[] {
  return readdirSync(MIGRATIONS_ROOT)
    .filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql")))
    .sort();
}

export function createTestDatabase(): TestDatabase {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const dir of migrationDirs()) {
    const sql = readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8");
    for (const statement of D1ApiAdapter.splitStatements(sql)) db.exec(statement);
  }

  const hooks: Pick<TestDatabase, "intercept"> = { intercept: null };

  interface Statement {
    query: string;
    bind(...values: unknown[]): Statement;
    all<T>(): Promise<{ results: T[]; success: boolean }>;
    runSync(): { results: unknown[]; success: boolean };
  }

  const binding = {
    prepare(query: string): Statement {
      let bound: unknown[] = [];
      const statement: Statement = {
        query,
        bind(...values: unknown[]) {
          bound = values;
          return statement;
        },
        runSync() {
          hooks.intercept?.(query);
          const rows = db.prepare(query).all(...(bound as never[]));
          return { results: rows, success: true };
        },
        all<T>() {
          try {
            return Promise.resolve(statement.runSync() as { results: T[]; success: boolean });
          } catch (err) {
            return Promise.reject(err);
          }
        },
      };
      return statement;
    },
    batch(statements: Statement[]) {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.runSync());
        db.exec("COMMIT");
        return Promise.resolve(results);
      } catch (err) {
        db.exec("ROLLBACK");
        return Promise.reject(err);
      }
    },
  } as unknown as D1Binding;

  return {
    db,
    binding,
    get intercept() {
      return hooks.intercept;
    },
    set intercept(hook) {
      hooks.intercept = hook;
    },
    count(table: string, where?: string): number {
      const sql = `SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`;
      return (db.prepare(sql).get() as { n: number }).n;
    },
    close() {
      db.close();
    },
  };
}

// ── Ids ──────────────────────────────────────────────────────

export function uuidOf(publicId: string): Uuid {
  const hex = publicId.slice(publicId.indexOf("_") + 1);
  return asUuid(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
}

function publicOf(prefix: string, uuid: string): string {
  return `${prefix}_${uuid.replace(/-/g, "")}`;
}

// ── The sibling workers ──────────────────────────────────────

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fetcherOf(handle: (request: Request) => Promise<Response> | Response): Fetcher {
  return {
    async fetch(input: unknown, init?: RequestInit): Promise<Response> {
      const request = input instanceof Request ? input : new Request(String(input), init);
      return handle(request);
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

/** KH-2: a person's role in a teamspace, which a test may give and take. */
export interface TeamspaceRole {
  subjectId: string;
  orgId: string;
  projectId: string;
  role: string;
}

/** membership-worker's authorization-context seam: the caller's role facts. */
export function membershipWorker(roles: readonly TeamspaceRole[] = []): Fetcher {
  return fetcherOf(async (request) => {
    const { subject, orgId } = (await request.json()) as { subject: { id: string }; orgId: string };
    const role = MEMBERSHIPS[subject.id]?.[orgId];
    const memberships: unknown[] = role ? [{ kind: "role_assignment", role, scope: { kind: "organization", orgId } }] : [];
    for (const r of roles) if (r.subjectId === subject.id && r.orgId === orgId) memberships.push({ kind: "role_assignment", role: r.role, scope: { kind: "project", orgId, projectId: r.projectId } });
    return jsonResponse({ data: { memberships }, meta: { requestId: "req_test", cursor: null } });
  });
}

/** policy-worker's authorize seam, answered by the real policy engine. */
export function policyWorker(): Fetcher & { actions: string[] } {
  const actions: string[] = [];
  const fetcher = fetcherOf(async (request) => {
    const body = (await request.json()) as AuthorizationRequest;
    actions.push(body.action);
    return jsonResponse({ data: authorize(body), meta: { requestId: "req_test", cursor: null } });
  });
  return Object.assign(fetcher, { actions });
}

export interface PagesCall {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface PagesStub extends Fetcher {
  calls: PagesCall[];
  /** Page public ids whose GET answers 404, as for an actor who cannot open them. */
  unreadable: Set<string>;
  /** Pages the caller may open and not change. */
  viewOnly: Set<string>;
  /** KX-5: what `GET /teamspaces` lists. */
  teamspaces: Array<Record<string, unknown>>;
  /** KX-5: pages someone else has a grant on. */
  shared: Set<string>;
  /** KX-5: pages only those they are shared with can open. */
  restricted: Set<string>;
  /** Pages the caller has full access to. */
  sharable: Set<string>;
  /** When true, the access question answers 503. */
  failAccess: boolean;
  /** When set, the next create answers with this instead of making a page. */
  refuseCreate: Response | null;
  /** When true, a create answers 500. */
  failCreate: boolean;
  /** KG-4: each page's blocks, by page public id, as `GET …/content` reads them. */
  blocks: Map<string, StubBlock[]>;
  /** When true, a block append answers 500. */
  failAppend: boolean;
  /** KV-5: uploaded files, by public id; `readers` (when set) are the only subjects who may open one. */
  files: Map<string, { mime: string; bytes: Uint8Array; size?: number; readers?: string[] }>;
  /** KY-2: where an uploaded file's bytes go as well. */
  bucket: AudioStore | null;
  /** KY-1: when true, deleting files answers 503. */
  failDelete: boolean;
  /** KY-2: a pages-worker from before it: files go, blocks stay. */
  beforeKy2: boolean;
  /** Runs before blocks are put on a page. */
  onAppend: (() => Promise<void>) | null;
  /** KY-1: when true, a file is made and its answer lost. */
  loseUpload: boolean | "no answer";
  /** KY-1: runs while a file is on its way. */
  onUpload: (() => void) | null;
}

/** A block as the stub stores and reads it back. */
export interface StubBlock {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: StubBlock[];
}

interface StubBlockInput {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: StubBlockInput[];
}

function withIds(blocks: StubBlockInput[]): StubBlock[] {
  return blocks.map((block) => {
    const { children, ...rest } = block;
    return { ...rest, id: block.id ?? crypto.randomUUID(), ...(children ? { children: withIds(children) } : {}) };
  });
}

const PAGE_PATH_RE = /^\/v1\/organizations\/([^/]+)\/pages(?:\/([^/]+))?$/;
const PAGE_SUB_RE = /^\/v1\/organizations\/([^/]+)\/pages\/([^/]+)\/(content|blocks)$/;

/**
 * pages-worker as meetings-worker sees it. A create writes a live `kp_pages`
 * row (what the real one does, without the document) and answers 201 with the
 * page; a read answers 200 unless the page is marked unreadable or is gone; a
 * delete trashes the page.
 */
export function pagesWorker(database: TestDatabase): PagesStub {
  // The closure reads the returned object, so a test's settings take effect.
  let stub!: PagesStub;
  const fetcher = fetcherOf(async (request) => {
    const url = new URL(request.url);
    // KY-1: a file's bytes are no text.
    const upload = request.method === "POST" ? url.pathname.match(/^\/v1\/organizations\/([^/]+)\/pages\/([^/]+)\/files$/) : null;
    const uploaded = upload ? new Uint8Array(await request.arrayBuffer()) : null;
    const text = (request.method === "POST" && !upload) || request.method === "PATCH" ? await request.text() : "";
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    stub.calls.push({ method: request.method, path: url.pathname, headers, body: text ? JSON.parse(text) : null });

    // KG-9: a call carrying an agent connection is refused as pages-worker
    // refuses it — read-only and not a GET, or a page outside its root's tree.
    const agentId = headers["x-agent-connection-id"];
    const pageInPath = url.pathname.match(PAGE_SUB_RE)?.[2] ?? url.pathname.match(PAGE_PATH_RE)?.[2];
    if (agentId !== undefined && agentRefuses(agentId, url.pathname.endsWith("/readable-pages") ? "GET" : request.method, pageInPath)) {
      return jsonResponse({ error: { code: "not_found" } }, 404);
    }

    // KY-1: a file added to a page, and files deleted for a recording.
    if (upload && uploaded) {
      stub.onUpload?.();
      const page = database.db.prepare(`SELECT trashed_at FROM kp_pages WHERE org_id = ? AND id = ?`).get(uuidOf(upload[1]!), uuidOf(upload[2]!)) as { trashed_at: string | null } | undefined;
      if (!page || stub.unreadable.has(upload[2]!)) return jsonResponse({ error: { code: "not_found" } }, 404);
      if (page.trashed_at) return jsonResponse({ error: { code: "page_in_trash" } }, 409);
      const id = headers["x-file-id"] ? uuidOf(headers["x-file-id"]) : crypto.randomUUID();
      const mime = headers["content-type"]!;
      stub.files.set(publicOf("file", id), { mime, bytes: uploaded });
      // KY-2: the bucket is the one the audio goes to.
      await stub.bucket?.put(`files/${id}`, uploaded, mime);
      database.db
        .prepare(`INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'image', ?)`)
        .run(id, uuidOf(upload[1]!), uuidOf(upload[2]!), `files/${id}`, decodeURIComponent(headers["x-file-name"] ?? ""), mime, uploaded.byteLength, headers["x-actor-subject-id"] ?? "");
      if (stub.loseUpload === "no answer") throw new Error("network");
      if (stub.loseUpload) return jsonResponse({ error: { code: "internal_error" } }, 503);
      return jsonResponse({ data: { file: { id: publicOf("file", id) } } }, 201);
    }
    if (url.pathname === "/v1/internal/pages/files/delete") {
      if (stub.failDelete || headers["x-internal-caller"] !== "meetings-worker") return jsonResponse({ error: { code: "internal_error" } }, 503);
      for (const id of (JSON.parse(text) as { fileIds: string[] }).fileIds) {
        stub.files.delete(id);
        database.db.prepare(`UPDATE kp_files SET deleted_at = '2026-12-23T00:00:00.000Z' WHERE id = ?`).run(uuidOf(id));
        // KY-2: out of the page as well.
        if (!stub.beforeKy2) for (const [pageId, blocks] of stub.blocks) {
          stub.blocks.set(pageId, blocks.filter((b) => b.props?.url !== `keeper://file/${id}`));
          project(pageId);
        }
      }
      return jsonResponse({ data: { deleted: 1, ...(stub.beforeKy2 ? {} : { outOfPage: true }) } });
    }

    // KE-5: nobody here has a Tasks database; todos-in-tasks.test.ts asks the real pages-worker.
    if (url.pathname.endsWith("/knowledge/todos")) {
      const asked = JSON.parse(text) as { do: string };
      return jsonResponse({ data: asked.do === "list" ? { todos: [], on: false } : asked.do === "remove" ? { removed: false } : asked.do === "move" ? { there: null } : { todo: null } });
    }

    // KG-17: many pages at once, those the caller can open.
    if (url.pathname.endsWith("/readable-pages")) {
      const asked = JSON.parse(text) as { pageIds: string[]; content?: boolean };
      const readable = asked.pageIds.filter((id) => !stub.unreadable.has(id) && !(agentId !== undefined && agentRefuses(agentId, "GET", id)));
      return jsonResponse({
        data: asked.content
          ? { pages: readable.map((pageId) => ({
                pageId,
                blocks: structuredClone(stub.blocks.get(pageId) ?? []),
                title: "Notes",
                kind: "page",
                databaseId: null,
                seq: 1,
                trashed: false,
              })), failed: 0 }
          : { pageIds: readable },
      });
    }

    // KV-5: a file's record with its signed address, then its bytes at that address.
    const fileId = url.pathname.match(/\/files\/([^/]+)(\/content)?$/);
    if (fileId) {
      const file = stub.files.get(fileId[1]!);
      const signed = url.searchParams.get("sig") === "ok";
      if (!file || (fileId[2] ? !signed : file.readers && !file.readers.includes(headers["x-actor-subject-id"] ?? ""))) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      if (fileId[2]) return new Response(file.bytes.slice(), { headers: { "content-type": file.mime } });
      return jsonResponse({
        data: {
          file: { id: fileId[1], mime: file.mime, size: file.size ?? file.bytes.byteLength },
          downloadUrl: `https://api.example.com/v1/files/${fileId[1]}/content?exp=1&sig=ok`,
          expiresAt: new Date().toISOString(),
        },
      });
    }

    const sub = url.pathname.match(PAGE_SUB_RE);
    if (sub && sub[3] === "blocks" && request.method === "POST") await stub.onAppend?.();
    if (sub) return blocksRoute(request.method, sub[2]!, sub[3]!, text);

    // KT-2 review: the caller's level on one page.
    const asked = url.pathname.match(/^\/v1\/organizations\/([^/]+)\/pages\/([^/]+)\/access$/);
    if (asked && request.method === "GET") {
      const row = database.db.prepare(`SELECT id, trashed_at FROM kp_pages WHERE org_id = ? AND id = ?`).get(uuidOf(asked[1]!), uuidOf(asked[2]!)) as { trashed_at: string | null } | undefined;
      if (!row || stub.unreadable.has(asked[2]!)) return jsonResponse({ error: { code: "not_found" } }, 404);
      if (stub.failAccess) return jsonResponse({ error: { code: "internal_error" } }, 503);
      return jsonResponse({ data: { read: true, level: stub.viewOnly.has(asked[2]!) ? "view" : stub.sharable.has(asked[2]!) ? "full" : "edit", canShare: stub.sharable.has(asked[2]!), write: !stub.viewOnly.has(asked[2]!) && row.trashed_at === null, restricted: stub.restricted.has(asked[2]!) ? { pageId: asked[2], title: "", inherited: false } : null, published: false, entries: stub.shared.has(asked[2]!) ? [{ principal: { email: "x@y.example" } }] : [{ principal: { userId: headers["x-actor-subject-id"] } }] } });
    }

    if (url.pathname.endsWith("/teamspaces")) return jsonResponse({ data: { teamspaces: stub.teamspaces } });

    const match = url.pathname.match(PAGE_PATH_RE);
    if (!match) return jsonResponse({ error: { code: "not_found" } }, 404);
    const orgId = uuidOf(match[1]!);
    const actor = headers["x-actor-subject-id"] ?? "";

    if (request.method === "POST" && !match[2]) {
      if (stub.refuseCreate) {
        const refusal = stub.refuseCreate;
        stub.refuseCreate = null;
        return refusal;
      }
      if (stub.failCreate) return jsonResponse({ error: { code: "internal_error" } }, 500);
      const body = JSON.parse(text) as { id?: string; title?: string; parentId?: string };
      // KN-1: a client-chosen id is kept.
      const id = body.id ? uuidOf(body.id) : crypto.randomUUID();
      const now = new Date().toISOString();
      database.db
        .prepare(
          `INSERT INTO kp_pages (id, org_id, parent_id, kind, title, position, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, 'page', ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, orgId, body.parentId ? uuidOf(body.parentId) : null, body.title ?? "", `a${id}`, actor, actor, now, now);
      return jsonResponse(
        {
          data: { page: { id: publicOf("pg", id), orgId: match[1], title: body.title ?? "", parentId: body.parentId ?? null } },
          meta: { requestId: headers["x-request-id"], cursor: null },
        },
        201,
      );
    }

    if (match[2]) {
      const pageId = uuidOf(match[2]);
      const row = database.db.prepare(`SELECT id FROM kp_pages WHERE org_id = ? AND id = ?`).get(orgId, pageId);
      if (!row) return jsonResponse({ error: { code: "not_found" } }, 404);
      if (request.method === "GET") {
        if (stub.unreadable.has(match[2])) return jsonResponse({ error: { code: "not_found" } }, 404);
        return jsonResponse({ data: { page: { id: match[2] }, breadcrumb: [] } });
      }
      // KX-5: a move, refused where the caller may not put a page.
      if (request.method === "PATCH") {
        const to = JSON.parse(text) as { parentId?: string | null; teamspaceId?: string };
        const parent = to.parentId ? (database.db.prepare(`SELECT teamspace_id, trashed_at FROM kp_pages WHERE org_id = ? AND id = ?`).get(orgId, uuidOf(to.parentId)) as { teamspace_id: string | null; trashed_at: string | null } | undefined) : null;
        if (parent === undefined || parent?.trashed_at || (to.parentId && (stub.viewOnly.has(to.parentId) || stub.unreadable.has(to.parentId)))) return jsonResponse({ error: { code: "not_found" } }, 404);
        database.db.prepare(`UPDATE kp_pages SET parent_id = ?, teamspace_id = ? WHERE id = ?`).run(to.parentId ? uuidOf(to.parentId) : null, parent ? parent.teamspace_id : to.teamspaceId ? uuidOf(to.teamspaceId) : null, pageId);
        return jsonResponse({ data: { page: { id: match[2] } } });
      }
      if (request.method === "DELETE") {
        const now = new Date().toISOString();
        database.db
          .prepare(`UPDATE kp_pages SET trashed_at = ?, trashed_root = id WHERE org_id = ? AND id = ?`)
          .run(now, orgId, pageId);
        return jsonResponse({ data: { page: { id: match[2] } } });
      }
    }
    return jsonResponse({ error: { code: "unsupported" } }, 405);
  });
  function agentRefuses(agentId: string, method: string, pagePublicId: string | undefined): boolean {
    const conn = database.db
      .prepare(`SELECT access, root_page_id, revoked_at FROM kp_agent_connections WHERE id = ?`)
      .get(uuidOf(agentId)) as { access: string; root_page_id: string | null; revoked_at: string | null } | undefined;
    if (!conn || conn.revoked_at !== null) return true;
    if (conn.access !== "write" && method !== "GET") return true;
    if (!conn.root_page_id || pagePublicId === undefined) return false;
    const hit = database.db
      .prepare(
        `WITH RECURSIVE anc(id, parent_id, trashed_at) AS (
           SELECT id, parent_id, trashed_at FROM kp_pages WHERE id = ?
           UNION
           SELECT p.id, p.parent_id, p.trashed_at FROM kp_pages p JOIN anc ON p.id = anc.parent_id
         )
         SELECT 1 AS hit FROM anc WHERE id = ? AND trashed_at IS NULL LIMIT 1`,
      )
      .get(uuidOf(pagePublicId), conn.root_page_id);
    return !hit;
  }

  // KG-4: the page's blocks. A read answers them with their ids; an append
  // inserts at the end (or where `replaceBlockIds` were, removing them) and
  // answers the new ids and a version id.
  /** kp_blocks as pages-worker keeps it beside the document: the images, which are what is read here. */
  function project(pageId: string): void {
    const page = database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(uuidOf(pageId)) as { org_id: string } | undefined;
    if (!page) return;
    database.db.prepare(`DELETE FROM kp_blocks WHERE page_id = ?`).run(uuidOf(pageId));
    (stub.blocks.get(pageId) ?? []).forEach((b, i) =>
      database.db.prepare(`INSERT INTO kp_blocks (page_id, id, org_id, position, type, props) VALUES (?, ?, ?, ?, ?, ?)`).run(uuidOf(pageId), b.id, page.org_id, i, b.type, JSON.stringify(b.props ?? {})),
    );
  }

  function blocksRoute(method: string, pageId: string, what: string, text: string): Response {
    if (stub.unreadable.has(pageId)) return jsonResponse({ error: { code: "not_found" } }, 404);
    const current = stub.blocks.get(pageId) ?? [];
    if (what === "content" && method === "GET") {
      return jsonResponse({ data: { blocks: structuredClone(current), seq: current.length } });
    }
    if (what === "blocks" && method === "POST") {
      if (stub.failAppend) return jsonResponse({ error: { code: "internal_error" } }, 500);
      const body = JSON.parse(text) as { blocks: StubBlockInput[]; replaceBlockIds?: string[] };
      const added = withIds(body.blocks);
      const replace = new Set(body.replaceBlockIds ?? []);
      const at = current.findIndex((block) => replace.has(block.id));
      const kept = current.filter((block) => !replace.has(block.id));
      const insertAt = at < 0 ? kept.length : current.slice(0, at).filter((block) => !replace.has(block.id)).length;
      kept.splice(insertAt, 0, ...added);
      stub.blocks.set(pageId, kept);
      project(pageId);
      const versionId = `ver_${crypto.randomUUID().replace(/-/g, "")}`;
      return jsonResponse({ data: { seq: kept.length, blockIds: added.map((block) => block.id), versionId } }, 201);
    }
    return jsonResponse({ error: { code: "unsupported" } }, 405);
  }

  stub = Object.assign(fetcher, {
    calls: [] as PagesCall[],
    unreadable: new Set<string>(),
    viewOnly: new Set<string>(),
    sharable: new Set<string>(),
    teamspaces: [],
    shared: new Set<string>(),
    restricted: new Set<string>(),
    failAccess: false,
    refuseCreate: null as Response | null,
    failCreate: false,
    blocks: new Map<string, StubBlock[]>(),
    failAppend: false,
    files: new Map<string, { mime: string; bytes: Uint8Array; size?: number; readers?: string[] }>(),
    failDelete: false,
    beforeKy2: false,
    onAppend: null,
    bucket: null as AudioStore | null,
    loseUpload: false as boolean | "no answer",
    onUpload: null as (() => void) | null,
  });
  return stub;
}

// ── Audio and speech-to-text (KG-3) ──────────────────────────

/** R2 as meetings-worker sees it: an in-memory map, with every call counted. */
export interface MemoryAudioStore extends AudioStore {
  objects: Map<string, { bytes: Uint8Array; contentType: string; activity: string | null }>;
  deleted: string[];
  /** When true, `put` throws. */
  failPut: boolean;
}

export function memoryAudioStore(): MemoryAudioStore {
  const store: MemoryAudioStore = {
    objects: new Map(),
    deleted: [],
    failPut: false,
    put(key, bytes, contentType, activity = null) {
      if (store.failPut) return Promise.reject(new Error("r2 down"));
      store.objects.set(key, { bytes: new Uint8Array(bytes), contentType, activity });
      return Promise.resolve();
    },
    get(key) {
      const object = store.objects.get(key);
      if (!object) return Promise.resolve(null);
      const copy = object.bytes.slice();
      return Promise.resolve({ bytes: copy.buffer, contentType: object.contentType, activity: object.activity });
    },
    delete(keys) {
      for (const key of keys) {
        store.objects.delete(key);
        store.deleted.push(key);
      }
      return Promise.resolve();
    },
  };
  return store;
}

/** The fake transcriber, counting its calls; `fail` makes the next calls throw. */
export interface TestTranscriber extends Transcriber {
  calls: number;
  fail: boolean;
}

export function testTranscriber(): TestTranscriber {
  const fake = createFakeTranscriber();
  const transcriber: TestTranscriber = {
    calls: 0,
    fail: false,
    async transcribe(audio, opts) {
      transcriber.calls += 1;
      if (transcriber.fail) throw new Error("stt down");
      return fake.transcribe(audio, opts);
    },
  };
  return transcriber;
}

// ── The world ────────────────────────────────────────────────

export interface Envelope {
  // Loose on purpose: each test narrows to the route it is asserting on.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any;
  meta?: { requestId: string; cursor: string | null };
  error?: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

export interface World {
  database: TestDatabase;
  env: Env;
  pages: PagesStub;
  policy: Fetcher & { actions: string[] };
  roles: TeamspaceRole[];
  audio: MemoryAudioStore;
  transcriber: TestTranscriber;
  /** KG-4: the notes model Enhance calls. */
  notes: FakeNotesModel;
  /** Call the worker the way api-edge does: the public path, plus actor headers. */
  call(
    method: string,
    path: string,
    options?: {
      actor?: Actor | null;
      body?: unknown;
      rawBody?: string;
      /** A binary body sent as it is, with no content-type of its own. */
      bytes?: Uint8Array | string;
      org?: string;
      headers?: Record<string, string>;
    },
  ): Promise<{ status: number; body: Envelope }>;
  /** Wait for the work handlers handed to `ctx.waitUntil`. */
  settle(): Promise<void>;
  close(): void;
}

export function createWorld(): World {
  const database = createTestDatabase();
  const pages = pagesWorker(database);
  const policy = policyWorker();
  const roles: TeamspaceRole[] = [];
  const audio = memoryAudioStore();
  pages.bucket = audio;
  const transcriber = testTranscriber();
  const notes = createFakeNotesModel();
  const env = {
    PLATFORM_DB: database.binding,
    PAGES_WORKER: pages,
    MEMBERSHIP_WORKER: membershipWorker(roles),
    POLICY_WORKER: policy,
    AUDIO_STORE: audio,
    TRANSCRIBER: transcriber,
    NOTES_MODEL: notes,
    ENVIRONMENT: "test",
  } as unknown as Env;
  const background: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      background.push(promise);
    },
  };

  return {
    database,
    env,
    pages,
    policy,
    roles,
    audio,
    transcriber,
    notes,
    async settle() {
      while (background.length > 0) await background.shift();
    },
    async call(method, path, options = {}) {
      const actor = options.actor === undefined ? OWNER : options.actor;
      const headers: Record<string, string> = { "x-request-id": "req_test" };
      if (actor) {
        headers["x-actor-subject-id"] = actor.subjectId;
        headers["x-actor-subject-type"] = actor.subjectType;
        headers["x-actor-email"] = "member@example.com";
      }
      const init: RequestInit = { method, headers };
      if (options.bytes !== undefined) {
        init.body = typeof options.bytes === "string" ? new TextEncoder().encode(options.bytes) : options.bytes;
      } else if (options.rawBody !== undefined) {
        headers["content-type"] = "application/json";
        init.body = options.rawBody;
      } else if (options.body !== undefined) {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }
      Object.assign(headers, options.headers ?? {});
      const org = options.org ?? ORG_A_PUBLIC;
      const response = await route(
        new Request(`https://meetings.internal/v1/organizations/${org}${path}`, init),
        env,
        ctx,
      );
      return { status: response.status, body: (await response.json()) as Envelope };
    },
    close() {
      database.close();
    },
  };
}
