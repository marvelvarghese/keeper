// KC-1: the live room. The `PageRoom` Durable Object runs in Node with a fake
// state (hibernation API, storage, alarm), fake sockets, and a stand-in
// pages-worker that holds each page's document and records every save. Each
// client is a real Y.Doc speaking y-protocols, so what reaches a client is
// what a browser would get.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { Env } from "@sync-worker/env";
import { base64ToBytes, bytesToBase64, MESSAGE_AUTH, MESSAGE_AWARENESS, MESSAGE_SYNC, readAwarenessUpdate, ROOM_CLOSE_CODES } from "@sync-worker/protocol";
import { FLUSH_DELAY_MS, PageRoom, ROOM_HEADERS, roomName, type RoomRuntime } from "@sync-worker/room";
import worker from "@sync-worker/index";

const ORG = "org_00000000000000000000000000000001";
const PAGE = "pg_00000000000000000000000000000001";
const ADA = "usr_000000000000000000000000000000a1";
const BEN = "usr_000000000000000000000000000000b2";
const CAL = "usr_000000000000000000000000000000c3";

// ── Fakes ────────────────────────────────────────────────────

class FakeSocket {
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

class FakeStorage {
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

class FakeState {
  storage = new FakeStorage();
  sockets: Array<{ ws: FakeSocket; tags: string[] }> = [];
  acceptWebSocket(ws: FakeSocket, tags: string[]): void {
    this.sockets.push({ ws, tags });
  }
  getWebSockets(tag?: string): FakeSocket[] {
    return this.sockets.filter((s) => !s.ws.closed && (tag === undefined || s.tags.includes(tag))).map((s) => s.ws);
  }
}

interface Save {
  userId: string;
  origin: string | null;
  schemaVersion: unknown;
  update: Uint8Array;
}

/** pages-worker, as the room sees it: GET and POST …/doc, as the actor in the headers. */
class FakePages {
  doc = new Y.Doc();
  saves: Save[] = [];
  loads: string[] = [];
  /** Users the page answers 404 to. */
  forbidden = new Set<string>();
  /** When set, every save answers this status. */
  failWith: number | null = null;

  constructor() {
    this.doc.getText("t").insert(0, "stored ");
  }

  async fetch(input: string, init: RequestInit): Promise<Response> {
    const url = new URL(input);
    expect(url.pathname).toBe(`/v1/organizations/${ORG}/pages/${PAGE}/doc`);
    const headers = new Headers(init.headers);
    const userId = headers.get("x-actor-subject-id")!;
    expect(headers.get("x-actor-subject-type")).toBe("user");
    if (this.forbidden.has(userId)) return Response.json({ error: { code: "not_found" } }, { status: 404 });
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

interface World {
  state: FakeState;
  pages: FakePages;
  env: Env;
  time: { now: number };
  room: PageRoom;
  /** A fresh object over the same storage and sockets: what an eviction and a wake look like. */
  restart(): PageRoom;
}

function createWorld(): World {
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
  };
  const make = () => new PageRoom(state as unknown as DurableObjectState, env);
  const world: World = {
    state,
    pages,
    env,
    time,
    room: make(),
    restart() {
      world.room = make();
      return world.room;
    },
  };
  return world;
}

/** A browser tab: its own Y.Doc, talking y-protocols to the room through `socket` (the room's end). */
class Client {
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
        },
      }),
    );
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

async function runAlarm(world: World): Promise<void> {
  expect(world.state.storage.alarm).not.toBeNull();
  world.time.now = world.state.storage.alarm!;
  world.state.storage.alarm = null;
  await world.room.alarm();
}

// ── The tests ────────────────────────────────────────────────

describe("PageRoom: two people in one page", () => {
  test("both load the stored document, and each sees the other's typing at once", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    expect((await ada.join()).status).toBe(101);
    expect((await ben.join()).status).toBe(101);
    expect(ada.text()).toBe("stored ");
    expect(ben.text()).toBe("stored ");
    // One load, as the first person in.
    expect(world.pages.loads).toEqual([ADA]);

    ada.type("hello");
    await ada.pump();
    await ben.pump();
    expect(ben.text()).toBe("stored hello");

    ben.type(" world");
    await ben.pump();
    await ada.pump();
    expect(ada.text()).toBe("stored hello world");
    // Nothing is saved before the alarm.
    expect(world.pages.saves).toHaveLength(0);
  });

  test("an update is stored before it is relayed, and an alarm is set two seconds out", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    world.state.storage.alarm = null;

    // The relay goes through ben's socket: check storage at the moment ben's socket gets it.
    let pendingWhenRelayed = -1;
    const send = ben.socket.send.bind(ben.socket);
    ben.socket.send = (data: Uint8Array) => {
      pendingWhenRelayed = world.state.storage.pendingCount();
      send(data);
    };
    ada.type("x");
    await ada.pump();
    expect(pendingWhenRelayed).toBe(1);
    expect(world.state.storage.alarm).toBe(world.time.now + FLUSH_DELAY_MS);
  });

  test("the alarm saves each person's edits merged, as that person, marked as the room's", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    ada.type("a1");
    await ada.pump();
    ada.type("a2");
    await ada.pump();
    await ben.pump();
    ben.type("b1");
    await ben.pump();

    await runAlarm(world);
    expect(world.pages.saves.map((s) => s.userId)).toEqual([ADA, BEN]);
    expect(world.pages.saves.every((s) => s.origin === "room")).toBe(true);
    expect(world.pages.saves.every((s) => s.schemaVersion === 1)).toBe(true);
    expect(world.pages.text()).toBe("stored a1a2b1");
    expect(world.state.storage.pendingCount()).toBe(0);
    expect(world.state.storage.alarm).toBeNull();
  });

  test("a save brings back what another writer stored meanwhile, to every socket", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    // An agent writes through pages-worker while the room is open.
    world.pages.doc.getText("t").insert(0, "[agent] ");
    ada.type("x");
    await ada.pump();
    await runAlarm(world);
    await ada.pump();
    await ben.pump();
    expect(ada.text()).toBe("[agent] stored x");
    expect(ben.text()).toBe("[agent] stored x");
  });
});

describe("PageRoom: awareness", () => {
  test("is relayed to the others, sent to someone who joins later, and cleared when the socket closes", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    await ada.awareness(101, 1, { user: { name: "Ada" }, cursor: null });
    await ben.pump();
    expect(ben.awarenessSeen).toEqual([{ clientId: 101, state: JSON.stringify({ user: { name: "Ada" }, cursor: null }) }]);
    // Not echoed to the sender.
    await ada.pump();
    expect(ada.awarenessSeen).toEqual([]);

    const cal = new Client(world, CAL);
    await cal.join();
    expect(cal.awarenessSeen.map((e) => e.clientId)).toEqual([101]);

    await ada.close();
    await ben.pump();
    expect(ben.awarenessSeen.at(-1)).toEqual({ clientId: 101, state: "null" });
  });
});

describe("PageRoom: read-only sockets", () => {
  test("a viewer receives edits, its own updates are dropped, and it is told once", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const viewer = new Client(world, CAL, false);
    await ada.join();
    await viewer.join();
    ada.type("hi");
    await ada.pump();
    await viewer.pump();
    expect(viewer.text()).toBe("stored hi");

    viewer.type("nope");
    await viewer.pump();
    viewer.type("again");
    await viewer.pump();
    expect(viewer.authMessages).toEqual(["read-only"]);
    await ada.pump();
    expect(ada.text()).toBe("stored hi");
    await runAlarm(world);
    expect(world.pages.saves.map((s) => s.userId)).toEqual([ADA]);
  });
});

describe("PageRoom: losing access and failures", () => {
  test("a save answered 404 drops that person's pending edits and closes their sockets with 4403", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    ada.type("a");
    await ada.pump();
    ben.type("b");
    await ben.pump();
    world.pages.forbidden.add(BEN);

    await runAlarm(world);
    expect(world.pages.saves.map((s) => s.userId)).toEqual([ADA]);
    expect(ben.socket.closed?.code).toBe(ROOM_CLOSE_CODES.FORBIDDEN);
    expect(ada.socket.closed).toBeNull();
    expect(world.state.storage.pendingCount()).toBe(0);
  });

  test("a failing pages-worker keeps the edits and re-arms the alarm with backoff", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    ada.type("a");
    await ada.pump();
    world.pages.failWith = 503;

    await runAlarm(world);
    expect(world.state.storage.pendingCount()).toBe(1);
    expect(world.state.storage.alarm).toBe(world.time.now + 4_000);
    await runAlarm(world);
    expect(world.state.storage.alarm).toBe(world.time.now + 8_000);

    world.pages.failWith = null;
    await runAlarm(world);
    expect(world.pages.text()).toBe("stored a");
    expect(world.state.storage.pendingCount()).toBe(0);
    expect(world.state.storage.data.has("backoff")).toBe(false);
  });

  test("someone who cannot open the page is refused before a socket is made", async () => {
    const world = createWorld();
    world.pages.forbidden.add(ADA);
    const response = await new Client(world, ADA).join();
    expect(response.status).toBe(404);
    expect(world.state.sockets).toHaveLength(0);
  });

  test("a text frame or garbage closes the socket with 4400", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    await world.room.webSocketMessage(ada.socket as unknown as WebSocket, "hello");
    expect(ada.socket.closed?.code).toBe(ROOM_CLOSE_CODES.BAD_FRAME);

    const ben = new Client(world, BEN);
    await ben.join();
    await ben.sendRaw(new Uint8Array([0, 2, 200, 1, 2]));
    expect(ben.socket.closed?.code).toBe(ROOM_CLOSE_CODES.BAD_FRAME);
  });
});

describe("PageRoom: hibernation and restarts", () => {
  test("the last socket's close saves at once, and nothing but the room's name is left", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    ada.type("bye");
    await ada.pump();
    await ada.close();
    expect(world.pages.text()).toBe("stored bye");
    expect(world.state.storage.pendingCount()).toBe(0);
    expect([...world.state.storage.data.keys()].sort()).toEqual(["meta", "seq"]);
  });

  test("a restart that keeps pending updates loads them over the stored document, then saves them", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    ada.type("unsaved");
    await ada.pump();
    await ben.pump();
    expect(world.state.storage.pendingCount()).toBe(1);

    // Evicted: the in-memory document is gone; storage and sockets remain.
    world.restart();
    // A new tab syncs from the woken room and sees the unsaved edit.
    const cal = new Client(world, CAL);
    await cal.join();
    expect(cal.text()).toBe("stored unsaved");
    expect(world.pages.loads).toEqual([ADA, CAL]);

    // Ben's existing socket keeps working after the wake.
    ben.type("!");
    await ben.pump();
    await cal.pump();
    expect(cal.text()).toBe("stored unsaved!");

    await runAlarm(world);
    expect(world.pages.saves.map((s) => s.userId)).toEqual([ADA, BEN]);
    expect(world.pages.text()).toBe("stored unsaved!");
  });

  test("a socket's attachment holds who it is, so a woken room still knows", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    world.restart();
    ada.type("after wake");
    await ada.pump();
    await runAlarm(world);
    expect(world.pages.saves.map((s) => s.userId)).toEqual([ADA]);
    expect(world.pages.text()).toBe("stored after wake");
  });

  test("a room refuses a socket for another page", async () => {
    const world = createWorld();
    await new Client(world, ADA).join();
    const response = await world.room.fetch(
      new Request("https://page-room.internal/socket", {
        headers: {
          upgrade: "websocket",
          [ROOM_HEADERS.org]: ORG,
          [ROOM_HEADERS.page]: "pg_00000000000000000000000000000002",
          [ROOM_HEADERS.user]: ADA,
          [ROOM_HEADERS.write]: "1",
        },
      }),
    );
    expect(response.status).toBe(409);
  });
});

describe("sync-worker", () => {
  test("names a room by organization and page", () => {
    expect(roomName(ORG, PAGE)).toBe(`${ORG}:${PAGE}`);
  });

  test("answers its health check and nothing else", async () => {
    const env: Env = { ENVIRONMENT: "test" };
    const health = await worker.fetch(new Request("https://sync.internal/health"), env);
    expect(health.status).toBe(200);
    expect(((await health.json()) as { data: { ok: boolean } }).data.ok).toBe(true);
    const other = await worker.fetch(new Request("https://sync.internal/v1/organizations/x/pages/y/room"), env);
    expect(other.status).toBe(404);
  });
});
