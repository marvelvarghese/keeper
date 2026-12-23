// The `PageRoom` Durable Object (keeper-collab KC-1, design §1): one per page,
// named `roomName(org, page)`. It holds the page's live sockets, relays Yjs
// sync and awareness between them, and saves each person's edits through
// pages-worker as that person.
//
// Hibernation. Sockets are accepted with `ctx.acceptWebSocket` and everything
// a socket needs after a wake is in its attachment. The object runs no timer:
// the storage alarm is its only clock. What survives eviction is in storage —
// the page it is for, who has written, and every update not yet saved. The
// `Y.Doc` in memory is a cache rebuilt on the next message (`room.loaded`).
//
// Persistence. An update from a writer is applied, appended to storage, and
// only then relayed. An alarm two seconds out merges each person's pending
// updates and posts them to pages-worker's merge route with that person's
// actor headers, so every edit is authorized at flush time, attributed to who
// typed it, and versioned by pages-worker's rules. A 404 drops that person's
// edits and closes their sockets (4403); a failure re-arms the alarm with
// backoff. The last socket's close flushes at once.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { Env } from "./env.js";
import { loadDoc, mergeDoc, pageAccess, type RoomActor } from "./pages-client.js";
import {
  awarenessMessage,
  base64ToBytes,
  bytesToBase64,
  MAX_FRAME_BYTES,
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
  readAwarenessUpdate,
  readOnlyMessage,
  ROOM_CLOSE_CODES,
  SYNC_STEP_1,
  syncMessage,
  updateMessage,
  type AwarenessEntry,
} from "./protocol.js";

/**
 * Headers sync-worker sets on the upgrade it forwards to the room, after it
 * checked the ticket (KC-2). Nothing else reaches the object.
 */
export const ROOM_HEADERS = {
  org: "x-room-org",
  page: "x-room-page",
  user: "x-room-user",
  email: "x-room-email",
  name: "x-room-name",
  /** "1" when the person may edit the page, else the socket is read-only. */
  write: "x-room-write",
  /** The app's editor schema version (KB-1). */
  schemaVersion: "x-room-schema-version",
  /** KC-2: the ticket's nonce and expiry (ms): a ticket opens one socket. */
  nonce: "x-room-nonce",
  ticketExpires: "x-room-ticket-expires",
} as const;

/** The host of the worker's calls to the object. */
export const ROOM_HOST = "https://page-room.internal";

/** Pending updates wait this long before a flush. */
export const FLUSH_DELAY_MS = 2_000;
/** The longest wait between flush attempts while pages-worker is failing. */
export const MAX_BACKOFF_MS = 60_000;
/** KC-2: how long an agent shows in the room's awareness after it writes. */
export const AGENT_PRESENCE_MS = 5_000;
/** The colour an agent's presence carries (the app draws its own for people). */
export const AGENT_COLOUR = "#6b7280";

/** A room's Durable Object name: the organization and page, as the public ids the routes carry. */
export function roomName(orgPublicId: string, pagePublicId: string): string {
  return `${orgPublicId}:${pagePublicId}`;
}

/** What the runtime gives the object; a seam so tests can run it in Node. */
export interface RoomRuntime {
  pair(): { client: WebSocket; server: WebSocket };
  /** The 101 answer carrying the client end. */
  upgrade(client: WebSocket): Response;
  now(): number;
}

export const workersRuntime: RoomRuntime = {
  pair() {
    const pair = new WebSocketPair();
    return { client: pair[0], server: pair[1] };
  },
  upgrade(client) {
    return new Response(null, { status: 101, webSocket: client });
  },
  now: () => Date.now(),
};

interface Meta {
  org: string;
  page: string;
}

/** Kept on each socket, so it survives hibernation. */
interface Attachment {
  userId: string;
  name: string;
  canWrite: boolean;
  /** Told once that its updates are dropped. */
  toldReadOnly: boolean;
  /** The awareness client ids this socket announced, with their last clock. */
  clients: Record<string, number>;
}

interface PendingRow {
  userId: string;
  /** A Yjs update, base64. */
  update: string;
  at: number;
}

const META_KEY = "meta";
/** KS-5: when the room next asks pages-worker again whether each person may still be here. */
const RECHECK_KEY = "recheck-at";
/** KS-5: sockets are re-checked this often, so a lost grant closes them without a reload. */
export const RECHECK_EVERY_MS = 5 * 60 * 1000;
/** KS-5 review: how many people a re-check asks about at once. */
const RECHECK_CONCURRENCY = 4;
const SEQ_KEY = "seq";
const BACKOFF_KEY = "backoff";
const PENDING_PREFIX = "p:";
const ACTOR_PREFIX = "actor:";
const NONCE_PREFIX = "nonce:";
const PRESENCE_PREFIX = "presence:";

/** An agent's transient awareness entry, kept until `until` so the alarm can say it left. */
interface Presence {
  clientId: number;
  clock: number;
  until: number;
}

/** What pages-worker posts for a write that did not come through the room (KC-2). */
interface ApplyBody {
  update?: unknown;
  writer?: { type?: unknown; id?: unknown; name?: unknown };
}

/** A stable awareness client id for an agent connection (FNV-1a, 31 bits, never 0). */
export function agentClientId(connectionId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < connectionId.length; i++) {
    hash ^= connectionId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash & 0x7fffffff) || 1;
}

function pendingKey(seq: number): string {
  return `${PENDING_PREFIX}${String(seq).padStart(12, "0")}`;
}

function log(level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>): void {
  // eslint-disable-next-line no-console -- structured operational line; ids only, never page content
  console[level](JSON.stringify({ level, msg, ...fields }));
}

function attachmentOf(ws: WebSocket): Attachment | null {
  const raw = ws.deserializeAttachment() as Partial<Attachment> | null;
  if (!raw || typeof raw.userId !== "string") return null;
  return {
    userId: raw.userId,
    name: typeof raw.name === "string" ? raw.name : "",
    canWrite: raw.canWrite === true,
    toldReadOnly: raw.toldReadOnly === true,
    clients: raw.clients && typeof raw.clients === "object" ? { ...raw.clients } : {},
  };
}

function send(ws: WebSocket, message: Uint8Array): void {
  try {
    ws.send(message);
  } catch {
    // The socket is closing; its close handler tidies up.
  }
}

function toBytes(message: string | ArrayBuffer | Uint8Array): Uint8Array | null {
  if (typeof message === "string") return null;
  return message instanceof Uint8Array ? message : new Uint8Array(message);
}

type LoadState = "loaded" | "forbidden" | "unavailable";

export class PageRoom {
  private readonly rt: RoomRuntime;
  private doc: Y.Doc | null = null;
  private loading: Promise<LoadState> | null = null;
  /** Updates the document emitted while a frame was applied; null when nothing is listening. */
  private captured: Uint8Array[] | null = null;
  /** The last awareness entry per client id, for sockets that join later. Lost on eviction; clients renew theirs. */
  private readonly awareness = new Map<number, AwarenessEntry>();
  private flushing: Promise<void> | null = null;
  /** Awareness client ids this room gave agents: a socket may not announce them (KC-2 review). */
  private readonly agentClients = new Set<number>();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
  ) {
    this.rt = env.ROOM_RUNTIME ?? workersRuntime;
  }

  // ── Entry points ──

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/socket" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      return this.accept(request);
    }
    if (url.pathname === "/apply" && request.method === "POST") {
      return this.applyOutside(request);
    }
    // KS-5: pages-worker changed who may open the page: ask again for everyone here.
    if (url.pathname === "/recheck" && request.method === "POST") {
      await this.recheckSockets();
      return Response.json({ rechecked: true });
    }
    // KE-7, KH-4: pages-worker is about to copy the page and put it in the trash, or to write only
    // if it is as someone saw it: what was typed is saved first.
    if (url.pathname === "/save" && request.method === "POST") {
      const typed = await this.saveNow();
      // `saved`: nothing is left to save. `typed`: what was there when asked is saved; more may have come since.
      return Response.json({ saved: (await this.ctx.storage.list({ prefix: PENDING_PREFIX, limit: 1 })).size === 0, typed });
    }
    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = attachmentOf(ws);
    const bytes = toBytes(message);
    if (!attachment || !bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_FRAME_BYTES) {
      ws.close(ROOM_CLOSE_CODES.BAD_FRAME, "bad frame");
      return;
    }
    const actor = await this.actorFor(attachment.userId);
    const loaded = actor ? await this.load(actor) : "forbidden";
    if (loaded === "forbidden") return this.closeUser(attachment.userId, ROOM_CLOSE_CODES.FORBIDDEN, "forbidden");
    if (loaded === "unavailable") {
      // The frame is lost; the client's next sync step 1 (on reconnect) repairs it.
      ws.close(1011, "unavailable");
      return;
    }

    try {
      const decoder = decoding.createDecoder(bytes);
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) await this.onSync(ws, attachment, decoder);
      else if (type === MESSAGE_AWARENESS) this.onAwareness(ws, attachment, decoding.readVarUint8Array(decoder));
      // Any other type (auth, query awareness) is ignored.
    } catch (error) {
      log("warn", "room.bad_frame", { error: error instanceof Error ? error.message : String(error) });
      ws.close(ROOM_CLOSE_CODES.BAD_FRAME, "bad frame");
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "closed");
    } catch {
      // Already closed.
    }
    await this.leave(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.leave(ws);
  }

  async alarm(): Promise<void> {
    await this.expirePresence();
    await this.flush();
    await this.armForPresence();
    // KS-5: every five minutes while anyone is here.
    const due = await this.ctx.storage.get<number>(RECHECK_KEY);
    if (due !== undefined && due <= this.rt.now()) await this.recheckSockets();
    await this.armRecheck();
  }

  /** KS-5: keeps the five-minute re-check armed while a socket is open. */
  private async armRecheck(): Promise<void> {
    if (this.ctx.getWebSockets().length === 0) {
      await this.ctx.storage.delete(RECHECK_KEY);
      return;
    }
    let due = await this.ctx.storage.get<number>(RECHECK_KEY);
    if (due === undefined || due <= this.rt.now()) {
      due = this.rt.now() + RECHECK_EVERY_MS;
      await this.ctx.storage.put(RECHECK_KEY, due);
    }
    await this.armAt(due);
  }

  /**
   * KS-5: asks pages-worker, as each person here, what they may do now. A
   * person who may no longer open the page is closed (forbidden) and their
   * record dropped; one who may no longer edit keeps reading, and their
   * updates are dropped from now on.
   * An unanswered question changes nothing.
   */
  async recheckSockets(): Promise<void> {
    const meta = await this.ctx.storage.get<Meta>(META_KEY);
    const pages = this.env.PAGES_WORKER;
    if (!meta || !pages) return;
    const users = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = attachmentOf(ws);
      if (a) users.add(a.userId);
    }
    // KS-5 review: a few at a time, so a large room does not wait on one by one.
    const queue = [...users];
    const results = new Map<string, Awaited<ReturnType<typeof pageAccess>> | "no-actor">();
    const worker = async () => {
      for (let userId = queue.shift(); userId !== undefined; userId = queue.shift()) {
        const actor = await this.actorFor(userId);
        results.set(userId, actor ? await pageAccess(pages, meta.org, meta.page, actor, `room-recheck-${crypto.randomUUID()}`) : "no-actor");
      }
    };
    await Promise.all(Array.from({ length: Math.min(RECHECK_CONCURRENCY, queue.length) }, worker));
    // Known: edits someone typed in the moments before losing edit are not
    // saved (pages-worker refuses them as that person now) and that save
    // closes their sockets; with saves every two seconds, that is what was
    // typed in the last two.
    for (const [userId, access] of results) {
      if (access === "no-actor" || access.kind === "forbidden") {
        this.closeUser(userId, ROOM_CLOSE_CODES.FORBIDDEN, "forbidden");
        await this.ctx.storage.delete(`${ACTOR_PREFIX}${userId}`);
      } else if (access.kind === "ok") {
        for (const ws of this.ctx.getWebSockets(userId)) {
          const a = attachmentOf(ws);
          if (a && a.canWrite !== access.write) ws.serializeAttachment({ ...a, canWrite: access.write, toldReadOnly: false } satisfies Attachment);
        }
      }
    }
  }

  // ── Joining ──

  private async accept(request: Request): Promise<Response> {
    const h = request.headers;
    const org = h.get(ROOM_HEADERS.org);
    const page = h.get(ROOM_HEADERS.page);
    const userId = h.get(ROOM_HEADERS.user);
    const nonce = h.get(ROOM_HEADERS.nonce);
    const ticketExpires = Number(h.get(ROOM_HEADERS.ticketExpires));
    if (!org || !page || !userId || !nonce || !Number.isFinite(ticketExpires)) {
      return new Response("missing room headers", { status: 400 });
    }
    const schema = Number(h.get(ROOM_HEADERS.schemaVersion) ?? "1");
    const actor: RoomActor = {
      userId,
      email: h.get(ROOM_HEADERS.email) || null,
      schemaVersion: Number.isInteger(schema) && schema >= 1 ? schema : 1,
    };

    const meta = await this.ctx.storage.get<Meta>(META_KEY);
    if (!meta) await this.ctx.storage.put(META_KEY, { org, page } satisfies Meta);
    else if (meta.org !== org || meta.page !== page) return new Response("wrong room", { status: 409 });

    // A ticket opens one socket: its nonce is kept until the ticket expires.
    if (!(await this.spendNonce(nonce, ticketExpires))) {
      return Response.json(
        { error: { code: "unauthenticated", message: "Invalid room ticket", details: {} } },
        { status: 401 },
      );
    }
    await this.ctx.storage.put(`${ACTOR_PREFIX}${userId}`, actor);

    const loaded = await this.load(actor);
    if (loaded === "forbidden") return new Response("not found", { status: 404 });
    if (loaded === "unavailable") return new Response("unavailable", { status: 503 });

    const { client, server } = this.rt.pair();
    this.ctx.acceptWebSocket(server, [userId]);
    server.serializeAttachment({
      userId,
      name: h.get(ROOM_HEADERS.name) ?? "",
      canWrite: h.get(ROOM_HEADERS.write) === "1",
      toldReadOnly: false,
      clients: {},
    } satisfies Attachment);

    await this.armRecheck();
    // Sync step 1: the room's state vector, so the client sends what the room lacks.
    send(server, syncMessage((encoder) => syncProtocol.writeSyncStep1(encoder, this.doc!)));
    if (this.awareness.size > 0) send(server, awarenessMessage([...this.awareness.values()]));
    return this.rt.upgrade(client);
  }

  /** True the first time a nonce is seen; drops the nonces of expired tickets on the way. */
  private async spendNonce(nonce: string, expires: number): Promise<boolean> {
    const key = `${NONCE_PREFIX}${nonce}`;
    if ((await this.ctx.storage.get(key)) !== undefined) return false;
    const now = this.rt.now();
    const kept = await this.ctx.storage.list<number>({ prefix: NONCE_PREFIX });
    const stale = [...kept].filter(([, until]) => until <= now).map(([k]) => k);
    if (stale.length > 0) await this.ctx.storage.delete(stale);
    await this.ctx.storage.put(key, expires);
    return true;
  }

  // ── Writes made elsewhere (KC-2) ──

  /**
   * A write pages-worker stored that did not come through this room: applied
   * and relayed when people are in the room, ignored when nobody is (the next
   * load reads the stored document). An agent shows in awareness for a few
   * seconds, which is how it appears in the presence bar while it writes.
   */
  private async applyOutside(request: Request): Promise<Response> {
    let body: ApplyBody;
    try {
      body = (await request.json()) as ApplyBody;
    } catch {
      return new Response("bad body", { status: 400 });
    }
    if (typeof body.update !== "string") return new Response("bad body", { status: 400 });
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return new Response(null, { status: 204 });

    // Loaded as someone in the room: pages-worker already authorized the write itself.
    const first = sockets.map(attachmentOf).find((a): a is Attachment => a !== null);
    const actor = first ? await this.actorFor(first.userId) : null;
    if (!actor || (await this.load(actor)) !== "loaded") return new Response(null, { status: 202 });

    let update: Uint8Array;
    try {
      update = base64ToBytes(body.update);
    } catch {
      return new Response("bad body", { status: 400 });
    }
    try {
      this.applyCapturing(update, "pages-worker");
    } catch {
      return new Response("bad update", { status: 400 });
    }
    // Relayed whole even when the room's copy had it already: a room that just
    // woke loaded it from the store, but its sockets have not seen it.
    // Applying a Yjs update twice is harmless.
    this.broadcast(updateMessage(update), null);

    const writer = body.writer;
    if (writer?.type === "agent" && typeof writer.id === "string") {
      await this.showAgent(writer.id, typeof writer.name === "string" ? writer.name.slice(0, 100) : "Agent");
    }
    return new Response(null, { status: 204 });
  }

  private async showAgent(connectionId: string, name: string): Promise<void> {
    const clientId = agentClientId(connectionId);
    const key = `${PRESENCE_PREFIX}${clientId}`;
    const previous = await this.ctx.storage.get<Presence>(key);
    const now = this.rt.now();
    const clock = Math.max((previous?.clock ?? 0) + 1, Math.floor(now / 1000));
    const entry: AwarenessEntry = {
      clientId,
      clock,
      state: JSON.stringify({ user: { name, color: AGENT_COLOUR, agent: true } }),
    };
    this.agentClients.add(clientId);
    this.awareness.set(clientId, entry);
    this.broadcast(awarenessMessage([entry]), null);
    const presence: Presence = { clientId, clock, until: now + AGENT_PRESENCE_MS };
    await this.ctx.storage.put(key, presence);
    await this.armAt(presence.until);
  }

  /** Says "gone" for every agent whose few seconds are up. */
  private async expirePresence(): Promise<void> {
    const now = this.rt.now();
    const all = await this.ctx.storage.list<Presence>({ prefix: PRESENCE_PREFIX });
    const gone: AwarenessEntry[] = [];
    const keys: string[] = [];
    for (const [key, presence] of all) {
      if (presence.until > now) continue;
      keys.push(key);
      gone.push({ clientId: presence.clientId, clock: presence.clock + 1, state: "null" });
      this.awareness.delete(presence.clientId);
      this.agentClients.delete(presence.clientId);
    }
    if (keys.length > 0) await this.ctx.storage.delete(keys);
    if (gone.length > 0) this.broadcast(awarenessMessage(gone), null);
  }

  private async armForPresence(): Promise<void> {
    const all = await this.ctx.storage.list<Presence>({ prefix: PRESENCE_PREFIX });
    const next = Math.min(...[...all.values()].map((p) => p.until));
    if (Number.isFinite(next)) await this.armAt(next);
  }

  /** Sets the alarm to `at` unless one is already set sooner. */
  private async armAt(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }

  // ── Frames ──

  private async onSync(ws: WebSocket, attachment: Attachment, decoder: decoding.Decoder): Promise<void> {
    const doc = this.doc!;
    const subtype = decoding.peekVarUint(decoder);
    if (subtype === SYNC_STEP_1) {
      decoding.readVarUint(decoder);
      const stateVector = decoding.readVarUint8Array(decoder);
      send(ws, syncMessage((encoder) => syncProtocol.writeSyncStep2(encoder, doc, stateVector)));
      return;
    }
    decoding.readVarUint(decoder);
    const update = decoding.readVarUint8Array(decoder);
    if (!attachment.canWrite) {
      if (!attachment.toldReadOnly) {
        send(ws, readOnlyMessage());
        ws.serializeAttachment({ ...attachment, toldReadOnly: true } satisfies Attachment);
      }
      return;
    }

    const changes = this.applyCapturing(update, ws);
    if (!changes) return;
    // Stored before it is relayed: an update someone has seen is never lost.
    await this.storePending(attachment.userId, changes);
    this.broadcast(updateMessage(changes), ws);
  }

  private onAwareness(ws: WebSocket, attachment: Attachment, payload: Uint8Array): void {
    const all = readAwarenessUpdate(payload);
    // An agent's entry is the room's to set: a socket cannot hide or impersonate it.
    const entries = all.filter((entry) => !this.agentClients.has(entry.clientId));
    if (entries.length === 0) return;
    const clients = { ...attachment.clients };
    for (const entry of entries) {
      if (entry.state === "null") {
        this.awareness.delete(entry.clientId);
        delete clients[String(entry.clientId)];
      } else {
        this.awareness.set(entry.clientId, entry);
        clients[String(entry.clientId)] = entry.clock;
      }
    }
    ws.serializeAttachment({ ...attachment, clients } satisfies Attachment);
    this.broadcast(entries.length === all.length ? this.rawAwareness(payload) : awarenessMessage(entries), ws);
  }

  private rawAwareness(payload: Uint8Array): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, payload);
    return encoding.toUint8Array(encoder);
  }

  /** Applies an update and answers what it changed, merged; null when it changed nothing. */
  private applyCapturing(update: Uint8Array, origin: unknown): Uint8Array | null {
    this.captured = [];
    try {
      Y.applyUpdate(this.doc!, update, origin);
      const got = this.captured;
      if (got.length === 0) return null;
      return got.length === 1 ? got[0]! : Y.mergeUpdates(got);
    } finally {
      this.captured = null;
    }
  }

  private broadcast(message: Uint8Array, except: WebSocket | null): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws !== except) send(ws, message);
    }
  }

  // ── Leaving ──

  private async leave(ws: WebSocket): Promise<void> {
    const attachment = attachmentOf(ws);
    if (attachment) {
      const gone: AwarenessEntry[] = Object.entries(attachment.clients).map(([id, clock]) => ({
        clientId: Number(id),
        clock: clock + 1,
        state: "null",
      }));
      for (const entry of gone) this.awareness.delete(entry.clientId);
      if (gone.length > 0) this.broadcast(awarenessMessage(gone), ws);
    }
    const others = this.ctx.getWebSockets().filter((s) => s !== ws);
    if (others.length === 0) {
      await this.flush();
      // KS-5: nobody left to re-check.
      await this.ctx.storage.delete(RECHECK_KEY);
    }
  }

  private closeUser(userId: string, code: number, reason: string): void {
    for (const ws of this.ctx.getWebSockets(userId)) {
      try {
        ws.close(code, reason);
      } catch {
        // Already closing.
      }
    }
  }

  // ── The document ──

  private async actorFor(userId: string): Promise<RoomActor | null> {
    return (await this.ctx.storage.get<RoomActor>(`${ACTOR_PREFIX}${userId}`)) ?? null;
  }

  /** Loads the document as `actor`, once, then applies the pending updates over it. */
  private load(actor: RoomActor): Promise<LoadState> {
    if (this.doc) return Promise.resolve("loaded");
    this.loading ??= this.loadOnce(actor).finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async loadOnce(actor: RoomActor): Promise<LoadState> {
    const meta = await this.ctx.storage.get<Meta>(META_KEY);
    if (!meta || !this.env.PAGES_WORKER) return "unavailable";
    const result = await loadDoc(this.env.PAGES_WORKER, meta.org, meta.page, actor);
    if (!result.ok) return result.forbidden ? "forbidden" : "unavailable";

    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, base64ToBytes(result.state));
      const pending = await this.ctx.storage.list<PendingRow>({ prefix: PENDING_PREFIX });
      for (const row of pending.values()) Y.applyUpdate(doc, base64ToBytes(row.update));
    } catch (error) {
      log("error", "room.load_failed", { org: meta.org, page: meta.page, error: error instanceof Error ? error.message : String(error) });
      return "unavailable";
    }
    doc.on("update", (update: Uint8Array) => {
      this.captured?.push(update);
    });
    this.doc = doc;
    log("info", "room.loaded", { org: meta.org, page: meta.page });
    return "loaded";
  }

  // ── Persistence ──

  private async storePending(userId: string, update: Uint8Array): Promise<void> {
    const seq = ((await this.ctx.storage.get<number>(SEQ_KEY)) ?? 0) + 1;
    const row: PendingRow = { userId, update: bytesToBase64(update), at: this.rt.now() };
    await this.ctx.storage.put({ [SEQ_KEY]: seq, [pendingKey(seq)]: row });
    // KS-5 review: the save comes FLUSH_DELAY_MS after the edit even when a
    // later alarm (the five-minute re-check) is set; armAt keeps the sooner.
    // While a failed save backs off, its alarm stands.
    if ((await this.ctx.storage.get(BACKOFF_KEY)) === undefined) {
      await this.armAt(this.rt.now() + FLUSH_DELAY_MS);
    } else if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(this.rt.now() + FLUSH_DELAY_MS);
    }
  }

  /** Whether everything typed before now is saved. A save under way may have started before the last of it, so it is asked again. */
  private async saveNow(): Promise<boolean> {
    const last = (await this.ctx.storage.get<number>(SEQ_KEY)) ?? 0;
    for (let i = 0; i < 3; i++) {
      const underWay = this.flushing !== null;
      await this.flush(true);
      const [first] = (await this.ctx.storage.list({ prefix: PENDING_PREFIX, limit: 1 })).keys();
      if (first === undefined || first > pendingKey(last)) return true;
      if (!underWay) return false;
    }
    return false;
  }

  /** Saves every pending update, each person's merged into one write made as them. */
  private flush(asked = false): Promise<void> {
    this.flushing ??= this.flushOnce(asked).finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /** `asked`: by someone waiting for it. When it fails, the room's own next try stays when it was. */
  private async flushOnce(asked: boolean): Promise<void> {
    const rows = await this.ctx.storage.list<PendingRow>({ prefix: PENDING_PREFIX });
    if (rows.size === 0) {
      await this.ctx.storage.delete(BACKOFF_KEY);
      return;
    }
    const meta = await this.ctx.storage.get<Meta>(META_KEY);
    const pages = this.env.PAGES_WORKER;

    const byUser = new Map<string, { keys: string[]; updates: Uint8Array[] }>();
    for (const [key, row] of rows) {
      const entry = byUser.get(row.userId) ?? { keys: [], updates: [] };
      entry.keys.push(key);
      entry.updates.push(base64ToBytes(row.update));
      byUser.set(row.userId, entry);
    }

    let retry = !meta || !pages;
    if (meta && pages) {
      for (const [userId, { keys, updates }] of byUser) {
        const actor = await this.actorFor(userId);
        if (!actor) {
          // No record of who this is: nothing can be saved as them.
          await this.ctx.storage.delete(keys);
          continue;
        }
        const merged = updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);
        const stateVector = this.doc ? bytesToBase64(Y.encodeStateVector(this.doc)) : null;
        const outcome = await mergeDoc(pages, meta.org, meta.page, actor, bytesToBase64(merged), stateVector);
        switch (outcome.kind) {
          case "saved":
            await this.ctx.storage.delete(keys);
            if (outcome.update && this.doc) this.applyFromServer(base64ToBytes(outcome.update));
            if (this.ctx.getWebSockets(userId).length === 0) await this.ctx.storage.delete(`${ACTOR_PREFIX}${userId}`);
            break;
          case "forbidden":
            await this.dropUser(userId, keys, ROOM_CLOSE_CODES.FORBIDDEN, "forbidden", meta);
            break;
          case "schema_too_new":
            await this.dropUser(userId, keys, ROOM_CLOSE_CODES.SCHEMA_TOO_NEW, "schema_too_new", meta);
            break;
          case "refused":
            log("warn", "room.flush_refused", { org: meta.org, page: meta.page, status: outcome.status });
            await this.dropUser(userId, keys, ROOM_CLOSE_CODES.REFUSED, "refused", meta);
            break;
          case "retry":
            retry = true;
            break;
        }
      }
    }

    if (retry && asked) {
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(this.rt.now() + FLUSH_DELAY_MS);
      return;
    }
    if (retry) {
      const attempt = ((await this.ctx.storage.get<number>(BACKOFF_KEY)) ?? 0) + 1;
      await this.ctx.storage.put(BACKOFF_KEY, attempt);
      const delay = Math.min(FLUSH_DELAY_MS * 2 ** attempt, MAX_BACKOFF_MS);
      log("warn", "room.flush_retry", { attempt, delayMs: delay });
      await this.ctx.storage.setAlarm(this.rt.now() + delay);
      return;
    }
    await this.ctx.storage.delete(BACKOFF_KEY);
    // Updates that arrived while this flush ran wait for the next one.
    const left = await this.ctx.storage.list({ prefix: PENDING_PREFIX, limit: 1 });
    if (left.size > 0) await this.armAt(this.rt.now() + FLUSH_DELAY_MS);
  }

  /**
   * Drops a person's pending edits and closes their sockets. The room's copy
   * of the document keeps them (others may already build on them), but they
   * are never saved as anyone: a later flush carries only each person's own
   * new changes.
   */
  private async dropUser(userId: string, keys: string[], code: number, reason: string, meta: Meta): Promise<void> {
    await this.ctx.storage.delete(keys);
    await this.ctx.storage.delete(`${ACTOR_PREFIX}${userId}`);
    log("warn", "room.dropped", { org: meta.org, page: meta.page, reason });
    this.closeUser(userId, code, reason);
  }

  /** What pages-worker had that the room lacked (another writer's edits): applied and sent to every socket. */
  private applyFromServer(update: Uint8Array): void {
    const changes = this.applyCapturing(update, "pages-worker");
    if (changes) this.broadcast(updateMessage(changes), null);
  }
}
