// Fakes shared by the sync-worker suites: the Durable Object's state
// (hibernation API, storage, alarm), sockets, a stand-in pages-worker, and a
// client that speaks y-protocols with a real Y.Doc.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { Env } from "@sync-worker/env";
import { base64ToBytes, bytesToBase64, MESSAGE_AUTH, MESSAGE_AWARENESS, MESSAGE_SYNC, readAwarenessUpdate } from "@sync-worker/protocol";
import { PageRoom, ROOM_HEADERS, type RoomRuntime } from "@sync-worker/room";

export const ORG = "org_00000000000000000000000000000001";
export const PAGE = "pg_00000000000000000000000000000001";
export const ADA = "usr_000000000000000000000000000000a1";
export const BEN = "usr_000000000000000000000000000000b2";
export const CAL = "usr_000000000000000000000000000000c3";

// ── Fakes ────────────────────────────────────────────────────

export function randomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class FakeSocket {
  sent: Uint8Array[] = [];
  closed: { code: number; reason: string } | null = null;
  private attachment: unknown = null;
  send(data: Uint8Array): void {
    if (this.closed) throw new Error("closed");
    this.sent.push(new Uint8Array(data));
  }
  close(code: number, reason: string): void {
    this.closed ??= { code, reason };
  }
  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
  /** Takes what the room sent since the last call. */
  drain(): Uint8Array[] {
    return this.sent.splice(0);
  }
}

export class FakeStorage {
  data = new Map<string, unknown>();
  alarm: number | null = null;
  get<T>(key: string): Promise<T | undefined> {
    return Promise.resolve(structuredClone(this.data.get(key)) as T | undefined);
  }
  put(keyOrEntries: string | Record<string, unknown>, value?: unknown): Promise<void> {
    if (typeof keyOrEntries === "string") this.data.set(keyOrEntries, structuredClone(value));
    else for (const [k, v] of Object.entries(keyOrEntries)) this.data.set(k, structuredClone(v));
    return Promise.resolve();
  }
  delete(keys: string | string[]): Promise<boolean | number> {
    if (typeof keys === "string") return Promise.resolve(this.data.delete(keys));
    let n = 0;
    for (const k of keys) if (this.data.delete(k)) n++;
    return Promise.resolve(n);
  }
  list<T>(options: { prefix?: string; limit?: number } = {}): Promise<Map<string, T>> {
    const keys = [...this.data.keys()].filter((k) => k.startsWith(options.prefix ?? "")).sort();
    const out = new Map<string, T>();
    for (const k of keys.slice(0, options.limit ?? keys.length)) out.set(k, structuredClone(this.data.get(k)) as T);
    return Promise.resolve(out);
  }
  getAlarm(): Promise<number | null> {
    return Promise.resolve(this.alarm);
  }
  setAlarm(at: number): Promise<void> {
    this.alarm = at;
    return Promise.resolve();
  }
  deleteAlarm(): Promise<void> {
    this.alarm = null;
    return Promise.resolve();
  }
  pendingCount(): number {
    return [...this.data.keys()].filter((k) => k.startsWith("p:")).length;
  }
}

export class FakeState {
  storage = new FakeStorage();
  sockets: Array<{ ws: FakeSocket; tags: string[] }> = [];
  acceptWebSocket(ws: FakeSocket, tags: string[]): void {
    this.sockets.push({ ws, tags });
  }
  getWebSockets(tag?: string): FakeSocket[] {
    return this.sockets.filter((s) => !s.ws.closed && (tag === undefined || s.tags.includes(tag))).map((s) => s.ws);
  }
}

export interface Save {
  userId: string;
  origin: string | null;
  schemaVersion: unknown;
  update: Uint8Array;
}

/** pages-worker, as the room sees it: GET and POST …/doc, as the actor in the headers. */
export class FakePages {
  doc = new Y.Doc();
  saves: Save[] = [];
  loads: string[] = [];
  /** Users the page answers 404 to. */
  forbidden = new Set<string>();
  /** When set, every save answers this status. */
  failWith: number | null = null;
  /** Users who may read but not edit (GET …/access). */
  readOnly = new Set<string>();
  accessChecks: string[] = [];

  constructor() {
    this.doc.getText("t").insert(0, "stored ");
  }

  async fetch(input: string, init: RequestInit): Promise<Response> {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const userId = headers.get("x-actor-subject-id")!;
    expect(headers.get("x-actor-subject-type")).toBe("user");
    if (this.forbidden.has(userId)) return Response.json({ error: { code: "not_found" } }, { status: 404 });
    if (url.pathname === `/v1/organizations/${ORG}/pages/${PAGE}/access`) {
      this.accessChecks.push(userId);
      return Response.json({ data: { read: true, write: !this.readOnly.has(userId) } });
    }
    expect(url.pathname).toBe(`/v1/organizations/${ORG}/pages/${PAGE}/doc`);
    if (init.method === "GET") {
      this.loads.push(userId);
      return Response.json({ data: { state: bytesToBase64(Y.encodeStateAsUpdate(this.doc)), seq: 1, schemaVersion: 1 } });
    }
    if (this.failWith) return Response.json({ error: { code: "internal" } }, { status: this.failWith });
    const body = JSON.parse(String(init.body)) as { update: string; stateVector?: string; schemaVersion?: number };
    const update = base64ToBytes(body.update);
    Y.applyUpdate(this.doc, update);
    this.saves.push({ userId, origin: headers.get("x-keeper-origin"), schemaVersion: body.schemaVersion, update });
    const diff = body.stateVector ? Y.encodeStateAsUpdate(this.doc, base64ToBytes(body.stateVector)) : Y.encodeStateAsUpdate(this.doc);
    return Response.json({ data: { seq: this.saves.length + 1, update: bytesToBase64(diff) } });
  }

  text(): string {
    return this.doc.getText("t").toString();
  }
}

export interface World {
  state: FakeState;
  pages: FakePages;
  env: Env;
  time: { now: number };
  room: PageRoom;
  /** Names asked of the PAGE_ROOM namespace. */
  roomNames(): string[];
  /** A fresh object over the same storage and sockets: what an eviction and a wake look like. */
  restart(): PageRoom;
}

export function createWorld(): World {
  const state = new FakeState();
  const pages = new FakePages();
  const time = { now: Date.parse("2026-12-22T10:00:00Z") };
  const runtime: RoomRuntime = {
    pair: () => ({ client: new FakeSocket() as unknown as WebSocket, server: new FakeSocket() as unknown as WebSocket }),
    upgrade: (client) => ({ status: 101, webSocket: client }) as unknown as Response,
    now: () => time.now,
  };
  const env: Env = {
    ENVIRONMENT: "test",
    PAGES_WORKER: pages as unknown as Fetcher,
    ROOM_RUNTIME: runtime,
    ROOM_TICKET_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
  };
  // One page, one room: the namespace answers the world's current object for any name.
  const names: string[] = [];
  env.PAGE_ROOM = {
    idFromName: (name: string) => {
      names.push(name);
      return { name } as unknown as DurableObjectId;
    },
    get: () => ({ fetch: (request: Request) => world.room.fetch(request) }) as unknown as DurableObjectStub,
  } as unknown as DurableObjectNamespace;
  const make = () => new PageRoom(state as unknown as DurableObjectState, env);
  const world: World = {
    state,
    pages,
    env,
    time,
    room: make(),
    roomNames: () => names,
    restart() {
      world.room = make();
      return world.room;
    },
  };
  return world;
}

/** A browser tab: its own Y.Doc, talking y-protocols to the room through `socket` (the room's end). */
export class Client {
  doc = new Y.Doc();
  socket!: FakeSocket;
  authMessages: string[] = [];
  awarenessSeen: Array<{ clientId: number; state: string }> = [];

  constructor(
    private readonly world: World,
    readonly userId: string,
    readonly canWrite = true,
  ) {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote" || !this.socket) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.pendingSends.push(encoding.toUint8Array(encoder));
    });
  }

  private pendingSends: Uint8Array[] = [];

  async join(): Promise<Response> {
    const response = await this.world.room.fetch(
      new Request("https://page-room.internal/socket", {
        headers: {
          upgrade: "websocket",
          [ROOM_HEADERS.org]: ORG,
          [ROOM_HEADERS.page]: PAGE,
          [ROOM_HEADERS.user]: this.userId,
          [ROOM_HEADERS.name]: `Name ${this.userId.slice(-2)}`,
          [ROOM_HEADERS.write]: this.canWrite ? "1" : "0",
          [ROOM_HEADERS.nonce]: randomNonce(),
          [ROOM_HEADERS.ticketExpires]: String(this.world.time.now + 60_000),
        },
      }),
    );
    return this.attach(response);
  }

  /** After a 101 from the room (directly or through the worker): take the room's end and handshake. */
  async attach(response: Response): Promise<Response> {
    if (response.status !== 101) return response;
    // The room's end is the socket it accepted last.
    this.socket = this.world.state.sockets.at(-1)!.ws;
    // The client's half of the handshake: its own step 1.
    await this.sendRaw(this.syncStep1());
    await this.pump();
    return response;
  }

  syncStep1(): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    return encoding.toUint8Array(encoder);
  }

  async sendRaw(message: Uint8Array): Promise<void> {
    await this.world.room.webSocketMessage(this.socket as unknown as WebSocket, message.slice().buffer);
  }

  /** Applies what the room sent; sends any reply (step 2, local updates). Repeats until quiet. */
  async pump(): Promise<void> {
    for (let round = 0; round < 10; round++) {
      const incoming = this.socket.drain();
      for (const message of incoming) {
        const decoder = decoding.createDecoder(message);
        const type = decoding.readVarUint(decoder);
        if (type === MESSAGE_SYNC) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          syncProtocol.readSyncMessage(decoder, encoder, this.doc, "remote");
          if (encoding.length(encoder) > 1) this.pendingSends.push(encoding.toUint8Array(encoder));
        } else if (type === MESSAGE_AWARENESS) {
          for (const e of readAwarenessUpdate(decoding.readVarUint8Array(decoder))) {
            this.awarenessSeen.push({ clientId: e.clientId, state: e.state });
          }
        } else if (type === MESSAGE_AUTH) {
          decoding.readVarUint(decoder);
          this.authMessages.push(decoding.readVarString(decoder));
        }
      }
      const out = this.pendingSends.splice(0);
      for (const message of out) await this.sendRaw(message);
      if (incoming.length === 0 && out.length === 0) return;
    }
  }

  type(text: string): void {
    const t = this.doc.getText("t");
    t.insert(t.length, text);
  }

  text(): string {
    return this.doc.getText("t").toString();
  }

  async awareness(clientId: number, clock: number, state: unknown): Promise<void> {
    const inner = encoding.createEncoder();
    encoding.writeVarUint(inner, 1);
    encoding.writeVarUint(inner, clientId);
    encoding.writeVarUint(inner, clock);
    encoding.writeVarString(inner, JSON.stringify(state));
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, encoding.toUint8Array(inner));
    await this.sendRaw(encoding.toUint8Array(encoder));
  }

  async close(): Promise<void> {
    this.socket.close(1000, "bye");
    await this.world.room.webSocketClose(this.socket as unknown as WebSocket, 1000);
  }
}

export async function runAlarm(world: World): Promise<void> {
  expect(world.state.storage.alarm).not.toBeNull();
  world.time.now = world.state.storage.alarm!;
  world.state.storage.alarm = null;
  await world.room.alarm();
}

