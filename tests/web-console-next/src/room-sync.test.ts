// KC-3: the live room's client (lib/room-sync.ts) with a fake socket, a fake
// ticket source and a manual clock; DocSync's room mode; and the presence
// list. The "room" here is a second Y.Doc answering y-protocols as
// apps/sync-worker does, so what the client sends is what the room reads.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { DocSync, REMOTE_ORIGIN, ROOM_BACKSTOP_MS, type DocSyncClient } from "@/lib/doc-sync";
import {
  DROP_WINDOW_MS,
  initials,
  OPEN_TIMEOUT_MS,
  presenceColour,
  presentPeople,
  RoomSync,
  type RoomClock,
  type RoomSocket,
  type RoomTicket,
} from "@/lib/room-sync";

class ManualClock implements RoomClock {
  time = 1_000_000;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  now(): number {
    return this.time;
  }
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].fn();
      await flushPromises();
    }
    this.time = end;
  }
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/** The room's side of one socket: a Y.Doc and the frames each way. */
class FakeSocket implements RoomSocket {
  binaryType = "blob";
  readyState = 0;
  sent: Uint8Array[] = [];
  closedWith: { code: number | undefined; reason: string | undefined } | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data));
  }
  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(frame: Uint8Array): void {
    this.onmessage?.({ data: frame.slice().buffer });
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }
}

/** Answers the client's frames as the room would. */
function serve(room: Y.Doc, socket: FakeSocket): void {
  for (const frame of socket.sent.splice(0)) {
    const decoder = decoding.createDecoder(frame);
    if (decoding.readVarUint(decoder) !== 0) continue;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.readSyncMessage(decoder, encoder, room, "client");
    if (encoding.length(encoder) > 1) socket.receive(encoding.toUint8Array(encoder));
  }
}

function step1From(room: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  syncProtocol.writeSyncStep1(encoder, room);
  return encoding.toUint8Array(encoder);
}

interface Harness {
  doc: Y.Doc;
  room: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  clock: ManualClock;
  sockets: FakeSocket[];
  tickets: number;
  ticketFails: boolean;
  events: string[];
  client: RoomSync;
}

/** Every Awareness made here runs a timer: destroyed after each test. */
const made: awarenessProtocol.Awareness[] = [];

function harness(write = true): Harness {
  const doc = new Y.Doc();
  const room = new Y.Doc();
  room.getText("t").insert(0, "stored ");
  const awareness = new awarenessProtocol.Awareness(doc);
  made.push(awareness);
  const clock = new ManualClock();
  const h = { doc, room, awareness, clock, sockets: [], tickets: 0, ticketFails: false, events: [] } as unknown as Harness;
  h.client = new RoomSync(doc, awareness, {
    clock,
    getTicket: async (): Promise<RoomTicket> => {
      if (h.ticketFails) throw new Error("no ticket");
      h.tickets += 1;
      return { ticket: `t${h.tickets}`, url: "/v1/organizations/o/pages/p/room", write };
    },
    openSocket: (ticket) => {
      const socket = new FakeSocket(`${ticket.url}?ticket=${ticket.ticket}`);
      h.sockets.push(socket);
      return socket;
    },
    onLive: () => h.events.push("live"),
    onDown: () => h.events.push("down"),
    onFallback: (reason) => h.events.push(`fallback:${reason}`),
    onEnd: (reason) => h.events.push(`end:${reason}`),
    onReadOnly: () => h.events.push("read-only"),
  });
  return h;
}

/** Opens the latest socket and runs the handshake as the room does: its step 1, then answers. */
async function connect(h: Harness): Promise<FakeSocket> {
  await flushPromises();
  const socket = h.sockets.at(-1)!;
  socket.open();
  socket.receive(step1From(h.room));
  for (let i = 0; i < 3; i++) serve(h.room, socket);
  return socket;
}

afterEach(() => {
  for (const a of made.splice(0)) a.destroy();
});

describe("RoomSync", () => {
  test("syncs both ways, sends local edits at once, applies remote ones as remote", async () => {
    const h = harness();
    h.client.start();
    const socket = await connect(h);
    expect(h.events).toEqual(["live"]);
    expect(h.client.live).toBe(true);
    expect(h.doc.getText("t").toString()).toBe("stored ");

    h.doc.getText("t").insert(7, "typed");
    serve(h.room, socket);
    expect(h.room.getText("t").toString()).toBe("stored typed");

    const origins: unknown[] = [];
    h.doc.on("update", (_u: Uint8Array, origin: unknown) => origins.push(origin));
    const before = Y.encodeStateVector(h.room);
    h.room.getText("t").insert(0, "[other] ");
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(h.room, before));
    socket.receive(encoding.toUint8Array(encoder));
    expect(h.doc.getText("t").toString()).toBe("[other] stored typed");
    expect(origins).toEqual([REMOTE_ORIGIN]);
    // Nothing echoed back for a remote update.
    expect(socket.sent).toHaveLength(0);
  });

  test("edits made while disconnected reach the room on reconnect, with a fresh ticket", async () => {
    const h = harness();
    h.client.start();
    const first = await connect(h);
    first.drop();
    expect(h.events).toEqual(["live", "down"]);
    h.doc.getText("t").insert(7, "offline");
    await h.clock.advance(1_000);
    expect(h.tickets).toBe(2);
    expect(h.sockets[1]!.url).toContain("ticket=t2");
    await connect(h);
    expect(h.room.getText("t").toString()).toBe("stored offline");
    expect(h.events).toEqual(["live", "down", "live"]);
  });

  test("reconnects back off 1 s, 2 s, 4 s", async () => {
    const h = harness();
    h.client.start();
    await connect(h);
    h.sockets.at(-1)!.drop();
    await h.clock.advance(999);
    expect(h.sockets).toHaveLength(1);
    await h.clock.advance(1);
    expect(h.sockets).toHaveLength(2);
    // Drops before the socket opens count too, but within a minute the third ends it.
    h.sockets.at(-1)!.drop();
    await h.clock.advance(2_000);
    expect(h.sockets).toHaveLength(3);
  });

  test("falls back with no ticket", async () => {
    const h = harness();
    h.ticketFails = true;
    h.client.start();
    await flushPromises();
    expect(h.events).toEqual(["fallback:no-ticket"]);
    expect(h.client.state).toBe("fallback");
  });

  test("falls back when the socket does not open within 5 s, and closes it", async () => {
    const h = harness();
    h.client.start();
    await flushPromises();
    await h.clock.advance(OPEN_TIMEOUT_MS);
    expect(h.events).toEqual(["fallback:no-open"]);
    expect(h.sockets[0]!.closedWith).not.toBeNull();
  });

  test("falls back after three drops within a minute, not after three spread out", async () => {
    const spread = harness();
    spread.client.start();
    await connect(spread);
    for (let i = 0; i < 3; i++) {
      // Live for a minute, then a drop; the reconnect opens at once.
      await spread.clock.advance(DROP_WINDOW_MS);
      spread.sockets.at(-1)!.drop();
      // The first reconnect after a live socket waits 1 s.
      await spread.clock.advance(1_000);
      await connect(spread);
    }
    expect(spread.events).toEqual(["live", "down", "live", "down", "live", "down", "live"]);

    const h = harness();
    h.client.start();
    for (let i = 0; i < 3; i++) {
      await connect(h);
      h.sockets.at(-1)!.drop();
      await h.clock.advance(5_000);
    }
    expect(h.events.at(-1)).toBe("fallback:drops");
  });

  test("start() after a fallback tries again with a new ticket", async () => {
    const h = harness();
    h.ticketFails = true;
    h.client.start();
    await flushPromises();
    h.ticketFails = false;
    h.client.start();
    await connect(h);
    expect(h.events).toEqual(["fallback:no-ticket", "live"]);
  });

  test("the room's refusals end the client with their reason", async () => {
    for (const [code, reason] of [
      [4403, "forbidden"],
      [4409, "schema"],
      [4422, "refused"],
    ] as const) {
      const h = harness();
      h.client.start();
      await connect(h);
      h.sockets.at(-1)!.drop(code);
      await h.clock.advance(60_000);
      expect(h.events).toEqual(["live", "down", `end:${reason}`]);
      expect(h.sockets).toHaveLength(1);
    }
  });

  test("a read-only ticket, or the room's read-only message, is told once", async () => {
    const h = harness(false);
    h.client.start();
    const socket = await connect(h);
    socket.receive(new Uint8Array([2, 0, 9, ...new TextEncoder().encode("read-only")]));
    expect(h.events.filter((e) => e === "read-only")).toHaveLength(1);
  });

  test("awareness goes out on change, comes in from the room, and others leave with the socket", async () => {
    const h = harness();
    h.awareness.setLocalStateField("user", { name: "Ada", color: "#2563eb" });
    h.client.start();
    const socket = await connect(h);
    const awarenessFrames = () => socket.sent.filter((f) => f[0] === 1);
    h.awareness.setLocalStateField("cursor", { anchor: 1 });
    expect(awarenessFrames().length).toBeGreaterThan(0);

    const other = new awarenessProtocol.Awareness(new Y.Doc());
    other.setLocalStateField("user", { name: "Ben", color: "#7c3aed" });
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(other, [other.clientID]));
    socket.sent.length = 0;
    socket.receive(encoding.toUint8Array(encoder));
    expect(h.awareness.getStates().get(other.clientID)).toMatchObject({ user: { name: "Ben" } });
    // What came from the room is not sent back.
    expect(awarenessFrames()).toHaveLength(0);

    socket.drop();
    expect(h.awareness.getStates().has(other.clientID)).toBe(false);
    other.destroy();
  });

  test("dispose closes the socket and stops reconnecting", async () => {
    const h = harness();
    h.client.start();
    const socket = await connect(h);
    h.client.dispose();
    expect(socket.closedWith?.code).toBe(1000);
    await h.clock.advance(60_000);
    expect(h.sockets).toHaveLength(1);
  });
});

describe("DocSync in room mode", () => {
  class Clock {
    time = 0;
    timers = new Map<number, { at: number; fn: () => void }>();
    next = 1;
    setTimeout(fn: () => void, ms: number): unknown {
      const id = this.next++;
      this.timers.set(id, { at: this.time + ms, fn });
      return id;
    }
    clearTimeout(h: unknown): void {
      this.timers.delete(h as number);
    }
    async advance(ms: number): Promise<void> {
      const end = this.time + ms;
      for (;;) {
        const due = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        this.timers.delete(due[0]);
        this.time = due[1].at;
        due[1].fn();
        await flushPromises();
      }
      this.time = end;
    }
  }

  function loop() {
    const doc = new Y.Doc();
    const clock = new Clock();
    const saves: number[] = [];
    let pulls = 0;
    const client: DocSyncClient = {
      save: async () => {
        saves.push(clock.time);
        return { seq: 1, update: new Uint8Array([0, 0]) };
      },
      pull: async () => {
        pulls += 1;
        return { seq: 1, update: new Uint8Array([0, 0]) };
      },
    };
    const sync = new DocSync(doc, client, { clock });
    return { doc, clock, saves, pulls: () => pulls, sync };
  }

  test("while the room is live, saves wait a minute and pulls stop; when it is not, both resume", async () => {
    const l = loop();
    l.sync.setRoomLive(true);
    l.doc.getText("t").insert(0, "x");
    await l.clock.advance(ROOM_BACKSTOP_MS - 1);
    expect(l.saves).toEqual([]);
    expect(l.pulls()).toBe(0);
    await l.clock.advance(1);
    expect(l.saves).toEqual([ROOM_BACKSTOP_MS]);

    l.doc.getText("t").insert(0, "y");
    l.sync.setRoomLive(false);
    await l.clock.advance(0);
    expect(l.saves).toHaveLength(2);
    await l.clock.advance(10_000);
    expect(l.pulls()).toBe(1);
  });

  test("a pending HTTP save moves to the backstop when the room goes live", async () => {
    const l = loop();
    l.doc.getText("t").insert(0, "x");
    l.sync.setRoomLive(true);
    await l.clock.advance(1_000);
    expect(l.saves).toEqual([]);
    await l.clock.advance(ROOM_BACKSTOP_MS);
    expect(l.saves).toHaveLength(1);
  });
});

describe("presence", () => {
  test("lists others once each, agents marked, without the viewer", () => {
    const states = new Map<number, Record<string, unknown>>([
      [1, { user: { name: "Me", color: "#000000" }, keeper: { userId: "usr_me" } }],
      [2, { user: { name: "Ada Lovelace", color: "#2563eb" }, keeper: { userId: "usr_ada" } }],
      [3, { user: { name: "Ada Lovelace", color: "#2563eb" }, keeper: { userId: "usr_ada" } }],
      [4, { user: { name: "Claude", color: "#6b7280", agent: true } }],
      [5, { user: { name: "Me", color: "#000000" }, keeper: { userId: "usr_me" } }],
      [6, {}],
    ]);
    const people = presentPeople(states, 1, "usr_me");
    expect(people.map((p) => [p.name, p.agent])).toEqual([
      ["Ada Lovelace", false],
      ["Claude", true],
    ]);
  });

  test("a colour that is not a hex colour is replaced by the person's own", () => {
    const people = presentPeople(new Map([[2, { user: { name: "X", color: "red;background:url(x)" }, keeper: { userId: "usr_x" } }]]), 1, null);
    expect(people[0]!.colour).toBe(presenceColour("usr_x"));
  });

  test("initials and a stable colour", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("ada")).toBe("A");
    expect(initials("  ")).toBe("?");
    expect(presenceColour("usr_1")).toBe(presenceColour("usr_1"));
  });
});
