// Test harness for pages-worker.
//
// The other worker suites in this repo hand their handlers a fake repository,
// which asserts what the handler asked for but never runs SQL. That is not
// enough here: the merge function's whole contract is in its SQL (the
// optimistic seq check, the atomic batch, recursive subtree statements). So
// this suite runs the worker's real router and repository against a real
// SQLite engine — `node:sqlite`, the same engine family as D1, with every
// migration applied through the migration runner's own statement splitter.
//
// membership-worker and policy-worker are stood in for by fetchers; the policy
// one evaluates the REAL policy engine, so "a viewer cannot write" is decided
// by the shipped role lists, not by a canned allow/deny.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import type { AuthorizationRequest } from "@saas/contracts/policy";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { asUuid, type Uuid } from "@saas/db/ids";
import { D1ApiAdapter } from "@saas/db/runner";
import { authorize } from "@saas/policy-engine";
import { getEditor } from "@pages-worker/doc/editor";
import type { Env } from "@pages-worker/env";
import type { FileStore, FileStoreObject, FileStoreRange } from "@pages-worker/files/store";
import { route } from "@pages-worker/router";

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
export const BILLING: Actor = { subjectId: "usr_00000000000000000000000000000004", subjectType: "user" };
/** A member of organization B only. */
export const OUTSIDER: Actor = { subjectId: "usr_00000000000000000000000000000005", subjectType: "user" };
/** A non-human actor with a builder's role: what an MCP connection will be. */
export const AGENT: Actor = { subjectId: "sp_00000000000000000000000000000006", subjectType: "service_principal" };
/** An API key holding the owner role (KS-7 review: keys do not share). */
export const OWNER_KEY: Actor = { subjectId: "sp_00000000000000000000000000000007", subjectType: "service_principal" };

/** An API key made to read (KU-2). */
export const READ_KEY: Actor = { subjectId: "sp_00000000000000000000000000000008", subjectType: "service_principal" };

/** subject id → organization UUID → role. */
const MEMBERSHIPS: Record<string, Record<string, string>> = {
  [OWNER.subjectId]: { [ORG_A]: "owner" },
  [BUILDER.subjectId]: { [ORG_A]: "builder" },
  [VIEWER.subjectId]: { [ORG_A]: "viewer" },
  [BILLING.subjectId]: { [ORG_A]: "billing_admin" },
  [OUTSIDER.subjectId]: { [ORG_B]: "owner" },
  [AGENT.subjectId]: { [ORG_A]: "builder" },
  [OWNER_KEY.subjectId]: { [ORG_A]: "owner" },
  [READ_KEY.subjectId]: { [ORG_A]: "viewer" },
};

// ── D1 over node:sqlite ──────────────────────────────────────

export interface TestDatabase {
  db: DatabaseSync;
  binding: D1Binding;
  /** How many atomic batches ran, and the statements of each. */
  batches: string[][];
  /**
   * Runs before every statement reaches the engine (each statement of a batch
   * before the batch begins). This is how a test lands another request in the
   * gap between a handler's read and its write, or makes one statement fail.
   */
  intercept: ((query: string) => Promise<void> | void) | null;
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

  const batches: string[][] = [];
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
          const rows = db.prepare(query).all(...(bound as never[]));
          return { results: rows, success: true };
        },
        all<T>() {
          const run = () => {
            try {
              return Promise.resolve(statement.runSync() as { results: T[]; success: boolean });
            } catch (err) {
              return Promise.reject(err);
            }
          };
          // Without an interceptor nothing is awaited, so the interleaving of
          // concurrent requests is exactly what it is without this seam.
          const hook = hooks.intercept;
          return hook ? Promise.resolve(hook(query)).then(run) : run();
        },
      };
      return statement;
    },
    // D1's batch is one implicit transaction, isolated from every other
    // request: all of it applies or none of it does. Mirrored with a real
    // SQLite transaction run WITHOUT yielding to the event loop, so two
    // "concurrent" merges in a test can interleave between their statements
    // exactly where they can on D1 — between batches, never inside one.
    batch(statements: Statement[]) {
      const run = () => {
        batches.push(statements.map((s) => s.query));
        db.exec("BEGIN");
        try {
          const results = statements.map((s) => s.runSync());
          db.exec("COMMIT");
          return Promise.resolve(results);
        } catch (err) {
          db.exec("ROLLBACK");
          return Promise.reject(err);
        }
      };
      const hook = hooks.intercept;
      if (!hook) return run();
      return statements
        .reduce((before, s) => before.then(() => hook(s.query)), Promise.resolve())
        .then(run);
    },
  } as unknown as D1Binding;

  return {
    db,
    binding,
    batches,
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

export function executorFor(database: TestDatabase) {
  return createSqlExecutor(database.binding);
}

// ── The two sibling workers ──────────────────────────────────

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function bodyOf(input: unknown, init?: RequestInit): Promise<unknown> {
  const text = input instanceof Request ? await input.text() : String(init?.body ?? "");
  return JSON.parse(text);
}

function fetcher(handle: (body: unknown) => Response): Fetcher & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async fetch(input: unknown, init?: RequestInit): Promise<Response> {
      const body = await bodyOf(input, init);
      calls.push(body);
      return handle(body);
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher & { calls: unknown[] };
}

/** KT-2: who is in which teamspace: project UUID → subject id → role. */
export type TeamspacePeople = Map<string, Map<string, string>>;
/** KT-4: the workspaces' groups: `grp_…` → its workspace and who is in it. */
export type Groups = Map<string, { orgId: string; people: Set<string> }>;

/**
 * membership-worker's two seams: the authorization context (the caller's role
 * facts, project-scoped ones included) and the internal project-members route
 * (KT-1's rules for `create` and `join`).
 */
export function membershipWorker(people: TeamspacePeople = new Map(), groups: Groups = new Map()): Fetcher & { calls: unknown[] } {
  return fetcher((body) => {
    // KT-4: the lookup of the groups a page is shared with.
    if (Array.isArray((body as { groupIds?: unknown }).groupIds)) {
      const { orgId, groupIds } = body as { orgId: string; groupIds: string[] };
      return jsonResponse({ data: { groups: groupIds.filter((id) => groups.get(id)?.orgId === orgId).map((id) => ({ id, name: id, memberCount: groups.get(id)!.people.size })) } });
    }
    if ((body as { mode?: string }).mode !== undefined) {
      const { projectId, subjectId, role, mode } = body as { projectId: string; subjectId: string; role: string; mode: string };
      const members = people.get(projectId) ?? new Map<string, string>();
      people.set(projectId, members);
      if (mode === "create" && members.size > 0) return jsonResponse({ error: { code: "conflict" } }, 409);
      const held = members.get(subjectId) ?? role;
      members.set(subjectId, held);
      return jsonResponse({ data: { member: { subjectId, role: held } } });
    }
    const { subject, orgId } = body as { subject: { id: string }; orgId: string };
    const role = MEMBERSHIPS[subject.id]?.[orgId];
    const memberships: unknown[] = role
      ? [{ kind: "role_assignment", role, scope: { kind: "organization", orgId } }]
      : [];
    if (role) {
      for (const [projectId, members] of people) {
        const held = members.get(subject.id);
        if (held) memberships.push({ kind: "role_assignment", role: held, scope: { kind: "project", orgId, projectId } });
      }
    }
    const inGroups = role ? [...groups].filter(([, g]) => g.orgId === orgId && g.people.has(subject.id)).map(([id]) => id) : [];
    return jsonResponse({ data: { memberships, groups: inGroups }, meta: { requestId: "req_test", cursor: null } });
  });
}

/** projects-worker as pages-worker sees it: makes a project, archives one. */
export interface ProjectsStub {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  created: Array<{ id: string; name: string; slug: string; actor: string | null }>;
  archived: string[];
}

export function projectsWorker(): ProjectsStub {
  const stub: ProjectsStub = {
    created: [],
    archived: [],
    fetch(input, init) {
      const path = new URL(input).pathname;
      if (init?.method === "DELETE") {
        stub.archived.push(path.slice(path.lastIndexOf("/") + 1));
        return Promise.resolve(jsonResponse({ data: {} }));
      }
      const { name, slug } = JSON.parse(String(init?.body)) as { name: string; slug: string };
      const id = `prj_${crypto.randomUUID().replace(/-/g, "")}`;
      stub.created.push({ id, name, slug, actor: new Headers(init?.headers).get("x-actor-subject-id") });
      return Promise.resolve(jsonResponse({ data: { project: { id, name, slug } } }, 201));
    },
  };
  return stub;
}

/** policy-worker's authorize seam, answered by the real policy engine. */
export function policyWorker(): Fetcher & { calls: unknown[] } {
  return fetcher((body) =>
    jsonResponse({ data: authorize(body as AuthorizationRequest), meta: { requestId: "req_test", cursor: null } }),
  );
}

export interface MemoryFileStore extends FileStore {
  objects: Map<string, { bytes: Uint8Array; mime: string }>;
  failNextPut: Error | null;
}

export function createMemoryFileStore(): MemoryFileStore {
  const objects = new Map<string, { bytes: Uint8Array; mime: string }>();
  const store: MemoryFileStore = {
    objects,
    failNextPut: null,
    async put(key, stream, _size, mime) {
      if (store.failNextPut) {
        const err = store.failNextPut;
        store.failNextPut = null;
        throw err;
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            total += value.byteLength;
          }
        }
      } finally {
        reader.releaseLock();
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      objects.set(key, { bytes: merged, mime });
    },
    async get(key, range?: FileStoreRange): Promise<FileStoreObject | null> {
      const entry = objects.get(key);
      if (!entry) return null;
      const slice = range
        ? entry.bytes.slice(range.offset, range.offset + range.length)
        : entry.bytes;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (slice.byteLength > 0) controller.enqueue(slice);
          controller.close();
        },
      });
      return {
        body,
        size: entry.bytes.byteLength,
        etag: `"etag-${key}"`,
        contentType: entry.mime,
      };
    },
    async delete(keys) {
      for (const key of keys) objects.delete(key);
    },
  };
  return store;
}

export interface World {
  database: TestDatabase;
  env: Env;
  policy: Fetcher & { calls: unknown[] };
  files: MemoryFileStore;
  /** KT-2: the teamspaces' people; a test changes who is in one here. */
  people: TeamspacePeople;
  /** KT-4: the groups; a test makes one and changes who is in it here. */
  groups: Groups;
  projects: ProjectsStub;
  /** Call the worker the way api-edge does: the public path, plus actor headers. */
  call(
    method: string,
    path: string,
    options?: {
      actor?: Actor | null;
      body?: unknown;
      org?: string;
      rawBody?: string;
      /** A body that arrives in chunks with no Content-Length, as a chunked upload does. */
      stream?: ReadableStream<Uint8Array>;
      /** Extra request headers (a declared Content-Length, say). */
      headers?: Record<string, string>;
    },
  ): Promise<{ status: number; body: Envelope }>;
  close(): void;
}

export interface Envelope {
  // Loose on purpose: each test narrows to the route it is asserting on.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any;
  meta?: { requestId: string; cursor: string | null };
  error?: { code: string; message: string; details: Record<string, unknown>; requestId: string };
}

export function createWorld(): World {
  const database = createTestDatabase();
  const policy = policyWorker();
  const files = createMemoryFileStore();
  const people: TeamspacePeople = new Map();
  const groups: Groups = new Map();
  const projects = projectsWorker();
  const env = {
    PLATFORM_DB: database.binding,
    MEMBERSHIP_WORKER: membershipWorker(people, groups),
    PROJECTS_WORKER: projects,
    POLICY_WORKER: policy,
    FILE_STORE: files,
    FILE_URL_SECRET: "test-file-url-secret-0123456789abcdef",
    PUBLIC_API_ORIGIN: "https://edge.test",
    ENVIRONMENT: "test",
  } as unknown as Env;

  return {
    database,
    env,
    policy,
    files,
    people,
    groups,
    projects,
    async call(method, path, options = {}) {
      const actor = options.actor === undefined ? OWNER : options.actor;
      const headers: Record<string, string> = { "x-request-id": "req_test" };
      if (actor) {
        headers["x-actor-subject-id"] = actor.subjectId;
        headers["x-actor-subject-type"] = actor.subjectType;
      }
      const init: RequestInit & { duplex?: "half" } = { method, headers };
      if (options.stream !== undefined) {
        headers["content-type"] = "application/json";
        init.body = options.stream;
        init.duplex = "half";
      } else if (options.rawBody !== undefined) {
        headers["content-type"] = "application/json";
        init.body = options.rawBody;
      } else if (options.body !== undefined) {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }
      Object.assign(headers, options.headers ?? {});
      const org = options.org ?? ORG_A_PUBLIC;
      const response = await route(new Request(`https://pages.internal/v1/organizations/${org}${path}`, init), env);
      return { status: response.status, body: (await response.json()) as Envelope };
    },
    close() {
      database.close();
    },
  };
}

// ── Ids ──────────────────────────────────────────────────────

export function pageUuid(publicId: string): Uuid {
  const hex = publicId.slice(publicId.indexOf("_") + 1);
  return asUuid(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  );
}

// ── Yjs documents, the way a browser tab holds one ───────────

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function fromBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64"));
}

export interface TestBlock {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: TestBlock[];
}

/** A stand-in for one browser tab: a Yjs document and the edits made in it. */
export class Tab {
  readonly doc = new Y.Doc();
  private pending: Uint8Array[] = [];

  constructor() {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") this.pending.push(update);
    });
  }

  /** Apply what the server sent. */
  receive(update: Uint8Array | string): void {
    Y.applyUpdate(this.doc, typeof update === "string" ? fromBase64(update) : update, "remote");
  }

  /** Make the document exactly these blocks (existing blocks are diffed, not recreated). */
  async replace(...blocks: TestBlock[]): Promise<void> {
    const editor = await getEditor();
    editor.blocksToYXmlFragment(blocks, this.doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  }

  /** Append blocks at the end, as typing a new block would. */
  async append(...blocks: TestBlock[]): Promise<void> {
    const editor = await getEditor();
    const fragment = this.doc.getXmlFragment(PAGE_DOC_FRAGMENT);
    editor.blocksToYXmlFragment([...editor.yXmlFragmentToBlocks(fragment), ...blocks], fragment);
  }

  /** Type at the end of the n-th top-level block's text. */
  type(blockIndex: number, text: string): void {
    const group = this.doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
    const container = group.get(blockIndex) as Y.XmlElement;
    const content = container.get(0) as Y.XmlElement;
    // An empty block has no text node yet; typing its first character makes one.
    let node = content.get(0) as Y.XmlText | undefined;
    if (!node) {
      node = new Y.XmlText();
      content.insert(0, [node]);
    }
    node.insert(node.length, text);
  }

  /** The local edits not yet sent, as one update; clears the queue. */
  takeUpdate(): Uint8Array {
    const update = this.pending.length > 0 ? Y.mergeUpdates(this.pending) : Y.encodeStateAsUpdate(new Y.Doc());
    this.pending = [];
    return update;
  }

  stateVector(): Uint8Array {
    return Y.encodeStateVector(this.doc);
  }

  /** Read from a copy: the editor deletes what its schema cannot read from the document it is given. */
  async blocks(): Promise<TestBlock[]> {
    const editor = await getEditor();
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(this.doc));
    return editor.yXmlFragmentToBlocks(copy.getXmlFragment(PAGE_DOC_FRAGMENT)) as TestBlock[];
  }

  /** The document's Yjs tree as markup: what is really stored, known to the server's schema or not. */
  markup(): string {
    return this.doc.getXmlFragment(PAGE_DOC_FRAGMENT).toString();
  }

  /**
   * Turn the n-th top-level block into a block type the server's schema does
   * not have, the way a newer editor's custom block would arrive.
   */
  makeUnknown(blockIndex: number, nodeName: string, text: string): void {
    const group = this.doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
    const container = group.get(blockIndex) as Y.XmlElement;
    this.doc.transact(() => {
      container.delete(0, container.length);
      const node = new Y.XmlElement(nodeName);
      node.setAttribute("tone", "warning");
      const content = new Y.XmlText();
      content.insert(0, text);
      node.insert(0, [content]);
      container.insert(0, [node]);
    });
  }

  /** The text of each top-level block, in order. */
  async texts(): Promise<string[]> {
    return (await this.blocks()).map((block) => plain(block.content));
  }
}

function plain(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(plain).join("");
  if (content && typeof content === "object") {
    const record = content as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    if ("content" in record) return plain(record.content);
  }
  return "";
}
