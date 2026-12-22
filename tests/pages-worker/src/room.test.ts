// KC-2: what pages-worker does for the live room. `GET …/access` answers what
// the actor may do with a page (the ticket's write bit), and every merge not
// made by a room is posted to sync-worker's apply route, naming who wrote it.

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { createWorld, fromBase64, ORG_A_PUBLIC, OUTSIDER, OWNER, Tab, VIEWER, type World } from "./harness.js";

let world: World;
let broadcasts: Array<{ url: string; update: Uint8Array; writer: { type: string; id: string; name: string } }>;

beforeEach(() => {
  world = createWorld();
  broadcasts = [];
  (world.env as { SYNC_WORKER?: Fetcher }).SYNC_WORKER = {
    fetch: async (input: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { update: string; writer: { type: string; id: string; name: string } };
      broadcasts.push({ url: input, update: fromBase64(body.update), writer: body.writer });
      return new Response(null, { status: 204 });
    },
  } as unknown as Fetcher;
});

afterEach(() => {
  world.close();
});

async function createPage(): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title: "Room" } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function createConn(name: string, access: "read" | "write"): Promise<string> {
  const res = await world.call("POST", "/agent-connections", { body: { name, access } });
  expect(res.status).toBe(201);
  return res.body.data.connection.id as string;
}

/** A tab that has the page's stored document, with "text" typed into the first block. */
async function typedUpdate(page: string, text: string): Promise<{ update: string; tab: Tab }> {
  const tab = new Tab();
  const got = await world.call("GET", `/pages/${page}/doc`);
  tab.receive(got.body.data.state as string);
  tab.takeUpdate();
  tab.type(0, text);
  return { update: Buffer.from(tab.takeUpdate()).toString("base64"), tab };
}

/** The page's text after applying `update` to a copy of `base`. */
async function textAfter(page: string, update: Uint8Array): Promise<string> {
  const got = await world.call("GET", `/pages/${page}/doc`);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(got.body.data.state as string));
  Y.applyUpdate(doc, update);
  return doc.getXmlFragment(PAGE_DOC_FRAGMENT).toString();
}

describe("GET …/pages/{id}/access", () => {
  test("a member who may edit reads and writes; a viewer only reads; an outsider gets 404", async () => {
    const page = await createPage();
    expect((await world.call("GET", `/pages/${page}/access`)).body.data).toMatchObject({ read: true, write: true });
    expect((await world.call("GET", `/pages/${page}/access`, { actor: VIEWER })).body.data).toMatchObject({
      read: true,
      write: false,
    });
    const outsider = await world.call("GET", `/pages/${page}/access`, { actor: OUTSIDER });
    expect(outsider.status).toBe(404);
    expect(outsider.body.error?.code).toBe("not_found");
  });

  test("a page in the trash is read-only, and one that does not exist is 404", async () => {
    const page = await createPage();
    expect((await world.call("DELETE", `/pages/${page}`)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/access`)).body.data).toMatchObject({ read: true, write: false });
    expect((await world.call("GET", "/pages/pg_00000000000000000000000000000abc/access")).status).toBe(404);
  });

  test("a read-only agent connection reads but does not write", async () => {
    const page = await createPage();
    const conn = await createConn("Reader", "read");
    const res = await world.call("GET", `/pages/${page}/access`, { headers: { "x-agent-connection-id": conn } });
    expect(res.body.data).toMatchObject({ read: true, write: false });
  });
});

describe("writes reach the page's room", () => {
  test("an HTTP save is posted to the room as the member who made it, with what it changed", async () => {
    const page = await createPage();
    const { update } = await typedUpdate(page, "from a tab");
    expect((await world.call("POST", `/pages/${page}/doc`, { body: { update } })).status).toBe(200);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]!.url).toBe(`https://sync.internal/internal/rooms/${ORG_A_PUBLIC}/${page}/apply`);
    expect(broadcasts[0]!.writer).toEqual({ type: "user", id: OWNER.subjectId, name: "" });
    expect(await textAfter(page, broadcasts[0]!.update)).toContain("from a tab");
  });

  test("the room's own saves are not sent back to it", async () => {
    const page = await createPage();
    const { update } = await typedUpdate(page, "from the room");
    const res = await world.call("POST", `/pages/${page}/doc`, { body: { update }, headers: { "x-keeper-origin": "room" } });
    expect(res.status).toBe(200);
    expect(broadcasts).toHaveLength(0);
  });

  test("a save that changes nothing sends nothing", async () => {
    const page = await createPage();
    const { update } = await typedUpdate(page, "once");
    await world.call("POST", `/pages/${page}/doc`, { body: { update } });
    await world.call("POST", `/pages/${page}/doc`, { body: { update } });
    expect(broadcasts).toHaveLength(1);
  });

  test("an agent's block writes are posted naming the agent", async () => {
    const page = await createPage();
    const conn = await createConn("Claude", "write");
    const headers = { "x-agent-connection-id": conn };
    const appended = await world.call("POST", `/pages/${page}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "agent text" }] },
      headers,
    });
    expect(appended.status).toBe(201);
    const blockId = (appended.body.data.blockIds as string[])[0]!;
    expect(
      (await world.call("PATCH", `/pages/${page}/blocks/${blockId}`, { body: { block: { type: "paragraph", content: "edited" } }, headers }))
        .status,
    ).toBe(200);
    expect((await world.call("DELETE", `/pages/${page}/blocks/${blockId}`, { headers })).status).toBe(200);
    expect(broadcasts.map((b) => b.writer)).toEqual([
      { type: "agent", id: conn, name: "Claude" },
      { type: "agent", id: conn, name: "Claude" },
      { type: "agent", id: conn, name: "Claude" },
    ]);
  });

  test("a refused write sends nothing", async () => {
    const page = await createPage();
    const { update } = await typedUpdate(page, "nope");
    expect((await world.call("POST", `/pages/${page}/doc`, { body: { update }, actor: VIEWER })).status).toBe(404);
    expect(broadcasts).toHaveLength(0);
  });

  test("with no sync-worker bound, saves work as before", async () => {
    delete (world.env as { SYNC_WORKER?: Fetcher }).SYNC_WORKER;
    const page = await createPage();
    const { update } = await typedUpdate(page, "alone");
    expect((await world.call("POST", `/pages/${page}/doc`, { body: { update } })).status).toBe(200);
  });
});
