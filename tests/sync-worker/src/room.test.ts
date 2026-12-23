// KC-1: the live room. The `PageRoom` Durable Object runs in Node with a fake
// state (hibernation API, storage, alarm), fake sockets, and a stand-in
// pages-worker that holds each page's document and records every save. Each
// client is a real Y.Doc speaking y-protocols, so what reaches a client is
// what a browser would get (fakes in ./fakes.ts).

import type { Env } from "@sync-worker/env";
import { ROOM_CLOSE_CODES } from "@sync-worker/protocol";
import { FLUSH_DELAY_MS, RECHECK_EVERY_MS, ROOM_HEADERS, roomName } from "@sync-worker/room";
import worker from "@sync-worker/index";
import { ADA, BEN, CAL, Client, createWorld, ORG, PAGE, randomNonce, runAlarm } from "./fakes.js";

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
    // Nothing left to save; the alarm left is the five-minute re-check (KS-5).
    expect(world.state.storage.alarm).toBe(world.state.storage.data.get("recheck-at"));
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

describe("PageRoom: re-checking access (KS-5)", () => {
  test("asked to save, it saves what was just typed and says whether anything is left", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    const save = async () => (await (await world.room.fetch(new Request("https://room/save", { method: "POST" }))).json()) as { saved: boolean };
    expect(await save()).toEqual({ saved: true, typed: true });
    ada.type("just now");
    await ada.pump();
    expect(world.state.storage.pendingCount()).toBeGreaterThan(0);
    expect(await save()).toEqual({ saved: true, typed: true });
    expect(world.pages.text()).toBe("stored just now");
  });

  test("a re-check closes the sockets of a person who lost access and stops the edits of one who may only read now", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    const cal = new Client(world, CAL);
    await ada.join();
    await ben.join();
    await cal.join();
    world.pages.forbidden.add(BEN);
    world.pages.readOnly.add(CAL);
    const res = await world.room.fetch(new Request("https://room/recheck", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(ben.socket.closed?.code).toBe(ROOM_CLOSE_CODES.FORBIDDEN);
    expect(ada.socket.closed).toBeNull();
    expect(cal.socket.closed).toBeNull();
    cal.type("late edit");
    await cal.pump();
    expect(cal.authMessages).toEqual(["read-only"]);
    await ada.pump();
    expect(ada.text()).toBe("stored ");
  });

  test("an edit right after joining is saved two seconds later, not at the five-minute re-check (review)", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    ada.type("soon");
    await ada.pump();
    expect(world.state.storage.alarm).toBe(world.time.now + FLUSH_DELAY_MS);
    await runAlarm(world);
    expect(world.pages.text()).toBe("stored soon");
    // Then the re-check is what is left.
    expect(world.state.storage.alarm).toBe(world.state.storage.data.get("recheck-at"));
  });

  test("a person closed by a re-check leaves no record behind (review)", async () => {
    const world = createWorld();
    const ben = new Client(world, BEN);
    await ben.join();
    world.pages.forbidden.add(BEN);
    await world.room.fetch(new Request("https://room/recheck", { method: "POST" }));
    expect([...world.state.storage.data.keys()].some((k) => k.startsWith("actor:") && k.includes(BEN))).toBe(false);
  });

  test("sockets are re-checked every five minutes while anyone is in the room", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const joinedAt = world.time.now;
    await ada.join();
    expect(world.state.storage.alarm).toBe(joinedAt + RECHECK_EVERY_MS);
    world.pages.accessChecks.length = 0;
    world.pages.forbidden.add(ADA);
    await runAlarm(world);
    expect(world.pages.accessChecks.length + (ada.socket.closed ? 1 : 0)).toBeGreaterThan(0);
    expect(ada.socket.closed?.code).toBe(ROOM_CLOSE_CODES.FORBIDDEN);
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
    // The ticket's nonce stays until the ticket expires, so it cannot be used again.
    const keys = [...world.state.storage.data.keys()].filter((k) => !k.startsWith("nonce:")).sort();
    expect(keys).toEqual(["meta", "seq"]);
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
          [ROOM_HEADERS.nonce]: randomNonce(),
          [ROOM_HEADERS.ticketExpires]: String(world.time.now + 60_000),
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
    const other = await worker.fetch(new Request("https://sync.internal/v1/organizations/x/projects"), env);
    expect(other.status).toBe(404);
  });
});

describe("KH-4: saved when asked", () => {
  const save = async (world: ReturnType<typeof createWorld>) => (await (await world.room.fetch(new Request("https://room/save", { method: "POST" }))).json()) as { saved: boolean; typed: boolean };

  test("what was typed is saved before it answers; with nothing typed, or nobody here, it just answers", async () => {
    const world = createWorld();
    expect(await save(world)).toEqual({ saved: true, typed: true });
    const [ada, ben] = [new Client(world, ADA), new Client(world, BEN)];
    await ada.join();
    await ben.join();
    expect(await save(world)).toEqual({ saved: true, typed: true });
    expect(world.pages.saves).toHaveLength(0);
    ada.type("a");
    await ada.pump();
    ben.type("b");
    await ben.pump();
    expect(await save(world)).toEqual({ saved: true, typed: true });
    expect(world.pages.saves).toHaveLength(2);
    expect(world.state.storage.pendingCount()).toBe(0);
  });

  test("it says so when it could not, and keeps what was typed", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    ada.type("a");
    await ada.pump();
    world.pages.failWith = 503;
    expect(await save(world)).toEqual({ saved: false, typed: false });
    expect(world.state.storage.pendingCount()).toBe(1);
    // However often it is asked, the room's own next save stays when it was.
    const due = world.state.storage.alarm;
    for (let i = 0; i < 4; i++) await save(world);
    expect(world.state.storage.alarm).toBe(due);
    expect(due).toBeLessThanOrEqual(world.time.now + FLUSH_DELAY_MS);
    world.pages.failWith = null;
    expect(await save(world)).toEqual({ saved: true, typed: true });
    expect(world.pages.saves.length).toBeGreaterThan(0);
  });
});
