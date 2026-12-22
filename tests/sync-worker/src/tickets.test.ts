// KC-2: room tickets, the socket route, and writes made outside the room.
// The worker's router runs against the room of ./fakes.ts: a real PageRoom
// over fake storage, with a stand-in pages-worker that answers the access
// route. A ticket is asked for as the edge would ask (actor headers), and the
// socket opened as the edge forwards it (the request whole, `?ticket=`).

import * as Y from "yjs";
import { bytesToBase64 } from "@sync-worker/protocol";
import { AGENT_PRESENCE_MS, agentClientId, roomName } from "@sync-worker/room";
import { route } from "@sync-worker/router";
import { signTicket, TICKET_TTL_MS, verifyTicket, type TicketPayload } from "@sync-worker/ticket";
import { ADA, BEN, CAL, Client, createWorld, ORG, PAGE, runAlarm, type World } from "./fakes.js";

const PAGE_2 = "pg_00000000000000000000000000000002";

function ticketRequest(user: string, body: unknown = {}, extra: Record<string, string> = {}): Request {
  return new Request(`https://sync.internal/v1/organizations/${ORG}/pages/${PAGE}/room-ticket`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-actor-subject-id": user,
      "x-actor-subject-type": "user",
      "x-actor-email": `${user}@example.com`,
      ...extra,
    },
    body: JSON.stringify(body),
  });
}

async function askTicket(world: World, user: string): Promise<{ ticket: string; url: string; expiresAt: string; write: boolean }> {
  const response = await route(ticketRequest(user), world.env, () => world.time.now);
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: { ticket: string; url: string; expiresAt: string; write: boolean } }).data;
}

function socketRequest(ticket: string | null, page = PAGE): Request {
  const query = ticket === null ? "" : `?ticket=${encodeURIComponent(ticket)}`;
  return new Request(`https://keeper-api-edge.example/v1/organizations/${ORG}/pages/${page}/room${query}`, {
    headers: {
      upgrade: "websocket",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      "sec-websocket-version": "13",
      origin: "https://app.example",
      // A caller cannot name themself: these are stripped, the ticket says who.
      "x-room-user": BEN,
      "x-actor-subject-id": BEN,
    },
  });
}

async function openWithTicket(world: World, client: Client, ticket: string): Promise<Response> {
  const response = await route(socketRequest(ticket), world.env, () => world.time.now);
  return client.attach(response);
}

describe("room tickets", () => {
  test("a ticket names the person, the page and their write access, and dies in 60 s", async () => {
    const world = createWorld();
    world.pages.readOnly.add(CAL);
    const ada = await askTicket(world, ADA);
    expect(ada.url).toBe(`/v1/organizations/${ORG}/pages/${PAGE}/room`);
    expect(Date.parse(ada.expiresAt)).toBe(world.time.now + TICKET_TTL_MS);
    expect(ada.write).toBe(true);
    const verified = await verifyTicket(world.env.ROOM_TICKET_SECRET!, ada.ticket, world.time.now);
    expect(verified.ok && verified.payload).toMatchObject({ sub: ADA, org: ORG, page: PAGE, write: true, sv: 1 });
    expect(world.pages.accessChecks).toEqual([ADA]);

    const cal = await askTicket(world, CAL);
    expect(cal.write).toBe(false);
  });

  test("someone who cannot read the page gets 404 and no ticket", async () => {
    const world = createWorld();
    world.pages.forbidden.add(ADA);
    const response = await route(ticketRequest(ADA), world.env, () => world.time.now);
    expect(response.status).toBe(404);
  });

  test("an agent, a service principal and an unauthenticated call get no ticket", async () => {
    const world = createWorld();
    const agent = await route(ticketRequest(ADA, {}, { "x-agent-connection-id": "agc_x" }), world.env);
    expect(agent.status).toBe(404);
    const service = await route(ticketRequest(ADA, {}, { "x-actor-subject-type": "service_principal" }), world.env);
    expect(service.status).toBe(404);
    const anonymous = await route(
      new Request(`https://sync.internal/v1/organizations/${ORG}/pages/${PAGE}/room-ticket`, { method: "POST" }),
      world.env,
    );
    expect(anonymous.status).toBe(401);
    expect(world.pages.accessChecks).toEqual([]);
  });

  test("the app's schema version rides in the ticket; a bad one is refused", async () => {
    const world = createWorld();
    const ok = await route(ticketRequest(ADA, { schemaVersion: 3 }), world.env, () => world.time.now);
    const { ticket } = ((await ok.json()) as { data: { ticket: string } }).data;
    const verified = await verifyTicket(world.env.ROOM_TICKET_SECRET!, ticket, world.time.now);
    expect(verified.ok && verified.payload.sv).toBe(3);
    const bad = await route(ticketRequest(ADA, { schemaVersion: 0 }), world.env);
    expect(bad.status).toBe(422);
  });

  test("without the secret, tickets answer 503", async () => {
    const world = createWorld();
    delete world.env.ROOM_TICKET_SECRET;
    expect((await route(ticketRequest(ADA), world.env)).status).toBe(503);
  });
});

describe("the room socket", () => {
  test("a ticket opens a socket as the person it names, whatever headers the caller added", async () => {
    const world = createWorld();
    const { ticket } = await askTicket(world, ADA);
    const ada = new Client(world, ADA);
    const response = await openWithTicket(world, ada, ticket);
    expect(response.status).toBe(101);
    expect(ada.text()).toBe("stored ");
    expect(world.roomNames()).toEqual([roomName(ORG, PAGE)]);
    ada.type("mine");
    await ada.pump();
    await runAlarm(world);
    // Saved as Ada, not as the BEN the request claimed.
    expect(world.pages.saves.map((s) => s.userId)).toEqual([ADA]);
  });

  test("a read-only ticket opens a read-only socket", async () => {
    const world = createWorld();
    world.pages.readOnly.add(CAL);
    const { ticket } = await askTicket(world, CAL);
    const cal = new Client(world, CAL, false);
    await openWithTicket(world, cal, ticket);
    cal.type("nope");
    await cal.pump();
    expect(cal.authMessages).toEqual(["read-only"]);
    expect(world.state.storage.pendingCount()).toBe(0);
  });

  test("a ticket used twice is refused the second time", async () => {
    const world = createWorld();
    const { ticket } = await askTicket(world, ADA);
    expect((await openWithTicket(world, new Client(world, ADA), ticket)).status).toBe(101);
    const again = await route(socketRequest(ticket), world.env, () => world.time.now);
    expect(again.status).toBe(401);
    expect(world.state.sockets).toHaveLength(1);
  });

  test("an expired ticket is refused", async () => {
    const world = createWorld();
    const { ticket } = await askTicket(world, ADA);
    world.time.now += TICKET_TTL_MS;
    const response = await route(socketRequest(ticket), world.env, () => world.time.now);
    expect(response.status).toBe(401);
    expect(world.state.sockets).toHaveLength(0);
  });

  test("a ticket for another page is refused", async () => {
    const world = createWorld();
    const { ticket } = await askTicket(world, ADA);
    const response = await route(socketRequest(ticket, PAGE_2), world.env, () => world.time.now);
    expect(response.status).toBe(401);
  });

  test("a ticket signed with another key, or altered, is refused", async () => {
    const world = createWorld();
    const payload: TicketPayload = {
      v: 1,
      sub: ADA,
      email: null,
      org: ORG,
      page: PAGE,
      write: true,
      sv: 1,
      exp: world.time.now + TICKET_TTL_MS,
      nonce: "0123456789abcdef0123456789abcdef",
    };
    const forged = await signTicket("another-secret", payload);
    expect((await route(socketRequest(forged), world.env, () => world.time.now)).status).toBe(401);

    // A real read-only ticket, its payload rewritten to say write: true.
    world.pages.readOnly.add(CAL);
    const { ticket } = await askTicket(world, CAL);
    const [body, signature] = ticket.split(".");
    const decoded = JSON.parse(Buffer.from(body!, "base64url").toString("utf8")) as TicketPayload;
    const altered = `${Buffer.from(JSON.stringify({ ...decoded, write: true })).toString("base64url")}.${signature}`;
    expect((await route(socketRequest(altered), world.env, () => world.time.now)).status).toBe(401);

    for (const garbage of ["", "a", "a.b.c", "!!!.???", `${body}.`]) {
      expect((await route(socketRequest(garbage), world.env, () => world.time.now)).status).toBe(401);
    }
  });

  test("no ticket is 401, no upgrade is 426", async () => {
    const world = createWorld();
    expect((await route(socketRequest(null), world.env)).status).toBe(401);
    const plain = new Request(`https://x/v1/organizations/${ORG}/pages/${PAGE}/room?ticket=x`);
    expect((await route(plain, world.env)).status).toBe(426);
  });
});

describe("writes made outside the room", () => {
  function applyRequest(update: Uint8Array, writer: unknown): Request {
    return new Request(`https://sync.internal/internal/rooms/${ORG}/${PAGE}/apply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ update: bytesToBase64(update), writer }),
    });
  }

  /** An edit as pages-worker would store it: made on a copy of the stored document. */
  function outsideEdit(world: World, text: string): Uint8Array {
    const before = Y.encodeStateVector(world.pages.doc);
    world.pages.doc.getText("t").insert(0, text);
    return Y.encodeStateAsUpdate(world.pages.doc, before);
  }

  test("reach everyone in the room at once, and are not saved again by the room", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    const response = await route(applyRequest(outsideEdit(world, "[tab] "), { type: "user", id: CAL, name: "" }), world.env);
    expect(response.status).toBe(204);
    await ada.pump();
    await ben.pump();
    expect(ada.text()).toBe("[tab] stored ");
    expect(ben.text()).toBe("[tab] stored ");
    expect(world.state.storage.pendingCount()).toBe(0);
  });

  test("an agent shows in awareness for a few seconds, then leaves", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    world.state.storage.alarm = null;
    await route(applyRequest(outsideEdit(world, "[agent] "), { type: "agent", id: "agc_1", name: "Claude" }), world.env);
    await ada.pump();
    expect(ada.text()).toBe("[agent] stored ");
    const id = agentClientId("agc_1");
    const shown = ada.awarenessSeen.find((e) => e.clientId === id);
    expect(JSON.parse(shown!.state)).toMatchObject({ user: { name: "Claude", agent: true } });
    // The connection's id is not shown to the room.
    expect(shown!.state).not.toContain("agc_1");
    expect(world.state.storage.alarm).toBe(world.time.now + AGENT_PRESENCE_MS);

    await runAlarm(world);
    await ada.pump();
    expect(ada.awarenessSeen.at(-1)).toEqual({ clientId: id, state: "null" });
    expect([...world.state.storage.data.keys()].some((k) => k.startsWith("presence:"))).toBe(false);
  });

  test("a socket cannot hide or impersonate an agent's presence", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    const ben = new Client(world, BEN);
    await ada.join();
    await ben.join();
    await route(applyRequest(outsideEdit(world, "[agent] "), { type: "agent", id: "agc_1", name: "Claude" }), world.env);
    await ben.pump();
    const id = agentClientId("agc_1");
    const seen = ben.awarenessSeen.length;
    // Ada claims the agent's client id: to say it left, and to rename it.
    await ada.awareness(id, 9_999_999_999, null);
    await ada.awareness(id, 9_999_999_999, { user: { name: "Not Claude", agent: true } });
    await ben.pump();
    expect(ben.awarenessSeen.slice(seen)).toEqual([]);
    // Ada's own entries still go through.
    await ada.awareness(424242, 1, { user: { name: "Ada" } });
    await ben.pump();
    expect(ben.awarenessSeen.at(-1)?.clientId).toBe(424242);
  });

  test("an empty room ignores them: the next load reads the stored document", async () => {
    const world = createWorld();
    const response = await route(applyRequest(outsideEdit(world, "x"), { type: "user", id: CAL, name: "" }), world.env);
    expect(response.status).toBe(204);
    expect(world.pages.loads).toEqual([]);
    const ada = new Client(world, ADA);
    await ada.join();
    expect(ada.text()).toBe("xstored ");
  });

  test("a room asleep with sockets open wakes, loads, and relays", async () => {
    const world = createWorld();
    const ada = new Client(world, ADA);
    await ada.join();
    world.restart();
    await route(applyRequest(outsideEdit(world, "late "), { type: "user", id: CAL, name: "" }), world.env);
    await ada.pump();
    expect(ada.text()).toBe("late stored ");
  });

  test("a malformed apply is refused", async () => {
    const world = createWorld();
    await new Client(world, ADA).join();
    const response = await route(
      new Request(`https://sync.internal/internal/rooms/${ORG}/${PAGE}/apply`, { method: "POST", body: "{" }),
      world.env,
    );
    expect(response.status).toBe(400);
  });
});
