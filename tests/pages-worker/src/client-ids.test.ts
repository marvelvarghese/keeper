// Client-chosen page ids and the deterministic seed (KN-1).
//
// `POST …/pages` with `id`: an unused v4 id creates that page (201); the same
// create again is a replay (200, the same page, one seed, one place in the
// tree); the id used otherwise is a clash (409, nothing about the page that
// holds it); an id that is not a v4 UUID is refused (422). The id grants
// nothing: the parent decides, as it does without one.

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { seedUpdateForPage } from "@saas/blocks/seed";
import { createPagesRepository } from "@saas/db/pages";
import {
  AGENT,
  ORG_A,
  ORG_B_PUBLIC,
  OUTSIDER,
  OWNER,
  VIEWER,
  createWorld,
  executorFor,
  fromBase64,
  pageUuid,
  toBase64,
  type Actor,
  type World,
} from "./harness.js";

const ID = "pg_0123456789ab4def8123456789abcdef";
const ID_2 = "pg_fedcba9876544321a123456789abcdef";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function create(body: Record<string, unknown>, actor: Actor = OWNER, org?: string) {
  return world.call("POST", "/pages", { body, actor, ...(org ? { org } : {}) });
}

async function createPage(body: Record<string, unknown> = {}, actor: Actor = OWNER): Promise<string> {
  const res = await create(body, actor);
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

function rowsWithId(publicId: string): number {
  return world.database.count("kp_pages", `id = '${pageUuid(publicId)}'`);
}

function createdEvents(): number {
  return world.database.count("events_event_log", "type = 'page.created'");
}

async function childIds(parent = "root"): Promise<string[]> {
  const res = await world.call("GET", `/pages?parent=${parent}`);
  expect(res.status).toBe(200);
  return (res.body.data.pages as Array<{ id: string }>).map((p) => p.id);
}

/** The page's stored document: its seq, its bytes, and its root block containers. */
async function docOf(pageId: string) {
  const res = await world.call("GET", `/pages/${pageId}/doc`);
  expect(res.status).toBe(200);
  const state = fromBase64(res.body.data.state as string);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  const roots = fragment.toArray().map((n) => (n as Y.XmlElement).nodeName);
  const group = fragment.get(0) as Y.XmlElement | undefined;
  const containers = (group?.toArray() ?? []).map((n) => {
    const c = n as Y.XmlElement;
    return { id: c.getAttribute("id"), children: c.toArray().map((x) => (x as Y.XmlElement).nodeName) };
  });
  return { seq: res.body.data.seq as number, state, roots, containers };
}

describe("POST /pages with a client-chosen id (KN-1)", () => {
  it("creates the page with that id (201), seeded with the deterministic seed", async () => {
    const res = await create({ id: ID, title: "Offline note" });
    expect(res.status).toBe(201);
    expect(res.body.data.page).toMatchObject({ id: ID, title: "Offline note", parentId: null, kind: "page" });
    expect(rowsWithId(ID)).toBe(1);
    expect(await childIds()).toEqual([ID]);

    const doc = await docOf(ID);
    expect(doc.seq).toBe(1);
    expect(doc.roots).toEqual(["blockGroup"]);
    expect(doc.containers).toEqual([{ id: "seed-0123456789ab", children: ["paragraph"] }]);
    // The stored document is the seed a browser would make for this page, byte for byte.
    expect(toBase64(doc.state)).toBe(toBase64(seedUpdateForPage(ID)));
    expect(createdEvents()).toBe(1);
  });

  it("creates a child with a client id under a parent", async () => {
    const parent = await createPage({ title: "Parent" });
    const res = await create({ id: ID, title: "Child", parentId: parent });
    expect(res.status).toBe(201);
    expect(res.body.data.page).toMatchObject({ id: ID, parentId: parent });
    expect(await childIds(parent)).toEqual([ID]);
  });

  it("answers the same create again with 200 and the same page: no second seed, no second place", async () => {
    const parent = await createPage({ title: "Parent" });
    const first = await create({ id: ID, title: "Trip plan", parentId: parent });
    expect(first.status).toBe(201);
    const before = await docOf(ID);
    const eventsBefore = createdEvents();

    const again = await create({ id: ID, title: "Trip plan", parentId: parent });
    expect(again.status).toBe(200);
    // The page as it is now (the seed moved its updatedAt after the 201 was built).
    const current = await world.call("GET", `/pages/${ID}`);
    expect(again.body.data.page).toEqual(current.body.data.page);
    expect(again.body.data.page).toMatchObject({
      id: ID,
      position: first.body.data.page.position,
      createdAt: first.body.data.page.createdAt,
    });

    // Still one row, one position in the tree, one root paragraph, the same document.
    expect(rowsWithId(ID)).toBe(1);
    expect(await childIds(parent)).toEqual([ID]);
    const after = await docOf(ID);
    expect(after.seq).toBe(before.seq);
    expect(toBase64(after.state)).toBe(toBase64(before.state));
    expect(after.containers).toEqual([{ id: "seed-0123456789ab", children: ["paragraph"] }]);
    expect(createdEvents()).toBe(eventsBefore);
  });

  it("a replay ignores where it asked to be placed (afterId) and still answers the page", async () => {
    const a = await createPage({ title: "A" });
    await create({ id: ID, title: "New" });
    const again = await create({ id: ID, title: "New", afterId: a });
    expect(again.status).toBe(200);
    expect(await childIds()).toEqual([a, ID]);
  });

  it("a replay of a page that was edited since still answers it, and keeps the edits", async () => {
    await create({ id: ID, title: "Note" });
    const tabDoc = new Y.Doc();
    Y.applyUpdate(tabDoc, (await docOf(ID)).state);
    const sv = Y.encodeStateVector(tabDoc);
    const paragraph = (((tabDoc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlElement)
      .get(0)) as Y.XmlElement;
    const text = new Y.XmlText();
    text.insert(0, "hello");
    paragraph.insert(0, [text]);
    const saved = await world.call("POST", `/pages/${ID}/doc`, {
      body: { update: toBase64(Y.encodeStateAsUpdate(tabDoc, sv)) },
    });
    expect(saved.status).toBe(200);
    const edited = await docOf(ID);

    const again = await create({ id: ID, title: "Note" });
    expect(again.status).toBe(200);
    const after = await docOf(ID);
    expect(after.seq).toBe(edited.seq);
    expect(toBase64(after.state)).toBe(toBase64(edited.state));
  });

  it("two identical creates at once: one 201, one 200, one page", async () => {
    const [a, b] = await Promise.all([create({ id: ID, title: "Same" }), create({ id: ID, title: "Same" })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.page.id).toBe(ID);
    expect(b.body.data.page.id).toBe(ID);
    expect(rowsWithId(ID)).toBe(1);
    expect(await childIds()).toEqual([ID]);
    expect((await docOf(ID)).containers).toHaveLength(1);
  });

  it("two different creates with one id at once: one 201, one 409", async () => {
    const [a, b] = await Promise.all([create({ id: ID, title: "One" }), create({ id: ID, title: "Two" })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(rowsWithId(ID)).toBe(1);
    expect(await childIds()).toEqual([ID]);
  });

  describe("a clash answers 409 conflict, with nothing about the page that holds the id", () => {
    function expectClash(res: Awaited<ReturnType<typeof create>>) {
      expect(res.status).toBe(409);
      expect(res.body.error?.code).toBe("conflict");
      expect(res.body.error?.details).toEqual({});
      expect(res.body.data).toBeUndefined();
    }

    it("the same id with another title", async () => {
      await create({ id: ID, title: "Original" });
      const res = await create({ id: ID, title: "Something else" });
      expectClash(res);
      expect(res.body.error?.message).not.toContain("Original");
      const got = await world.call("GET", `/pages/${ID}`);
      expect(got.body.data.page.title).toBe("Original");
    });

    it("the same id under another parent (or at the top level)", async () => {
      const p1 = await createPage({ title: "P1" });
      const p2 = await createPage({ title: "P2" });
      await create({ id: ID, title: "Child", parentId: p1 });
      expectClash(await create({ id: ID, title: "Child", parentId: p2 }));
      expectClash(await create({ id: ID, title: "Child" }));
      expect(await childIds(p1)).toEqual([ID]);
      expect(await childIds(p2)).toEqual([]);
    });

    it("the id of a page in the trash", async () => {
      await create({ id: ID, title: "Gone" });
      expect((await world.call("DELETE", `/pages/${ID}`)).status).toBe(200);
      expectClash(await create({ id: ID, title: "Gone" }));
      expect(rowsWithId(ID)).toBe(1);
    });

    it("the id of a page the server made", async () => {
      const existing = await createPage({ title: "Server made" });
      // A server-made id is a v4 UUID too, so it passes validation.
      expectClash(await create({ id: existing, title: "Server made", parentId: existing }));
      expectClash(await create({ id: existing, title: "Other" }));
    });

    it("an id taken in another workspace: 409, and that workspace's page is not touched or shown", async () => {
      const foreign = await create({ id: ID, title: "Org B secret" }, OUTSIDER, ORG_B_PUBLIC);
      expect(foreign.status).toBe(201);

      const res = await create({ id: ID, title: "Org B secret" });
      expectClash(res);
      expect(JSON.stringify(res.body)).not.toContain("Org B secret");
      expect(JSON.stringify(res.body)).not.toContain(ORG_B_PUBLIC);
      // Not visible from org A, and org B's page is as it was.
      expect((await world.call("GET", `/pages/${ID}`)).status).toBe(404);
      const inB = await world.call("GET", `/pages/${ID}`, { actor: OUTSIDER, org: ORG_B_PUBLIC });
      expect(inB.status).toBe(200);
      expect(inB.body.data.page.title).toBe("Org B secret");
      expect(rowsWithId(ID)).toBe(1);
      expect(await childIds()).toEqual([]);
    });
  });

  describe("an id that is not a v4 UUID answers 422 on `id`", () => {
    it.each([
      ["version 1", "pg_0123456789ab1def8123456789abcdef"],
      ["variant 0", "pg_0123456789ab4def0123456789abcdef"],
      ["upper case", "pg_0123456789AB4DEF8123456789ABCDEF"],
      ["too short", "pg_0123456789ab4def8123456789abcde"],
      ["no prefix", "0123456789ab4def8123456789abcdef"],
      ["another prefix", "file_0123456789ab4def8123456789abcdef"],
      ["a UUID with dashes", "pg_01234567-89ab-4def-8123-456789abcdef"],
      ["empty", ""],
      ["null", null],
      ["a number", 42],
    ])("%s", async (_label, id) => {
      const res = await create({ id, title: "x" });
      expect(res.status).toBe(422);
      expect(res.body.error?.code).toBe("validation_failed");
      expect(Object.keys(res.body.error?.details.fields ?? {})).toEqual(["id"]);
      expect(world.database.count("kp_pages")).toBe(0);
    });
  });

  describe("the id is not a capability: the parent decides", () => {
    it("a member who may not create pages gets 404, and the id stays unused", async () => {
      const res = await create({ id: ID, title: "x" }, VIEWER);
      expect(res.status).toBe(404);
      expect(rowsWithId(ID)).toBe(0);
      expect((await create({ id: ID, title: "x" })).status).toBe(201);
    });

    it("someone outside the workspace gets 404, and the id stays unused", async () => {
      const res = await create({ id: ID, title: "x" }, OUTSIDER);
      expect(res.status).toBe(404);
      expect(rowsWithId(ID)).toBe(0);
    });

    it("a parent the actor cannot see (another workspace's) answers 404, as without an id", async () => {
      const foreignParent = await create({ title: "B parent" }, OUTSIDER, ORG_B_PUBLIC);
      expect(foreignParent.status).toBe(201);
      const parentId = foreignParent.body.data.page.id as string;
      const without = await create({ title: "x", parentId });
      const withId = await create({ id: ID, title: "x", parentId });
      expect(without.status).toBe(404);
      expect(withId.status).toBe(404);
      expect(withId.body).toEqual(without.body);
      expect(rowsWithId(ID)).toBe(0);
    });

    it("an agent confined to a subtree cannot create, or replay, outside it", async () => {
      const outside = await createPage({ title: "Outside" });
      const root = await createPage({ title: "Scoped root" });
      const conn = await world.call("POST", "/agent-connections", {
        body: { name: "Scoped", access: "write", rootPageId: root },
      });
      expect(conn.status).toBe(201);
      const headers = { "x-agent-connection-id": conn.body.data.connection.id as string };

      // Outside its tree: 404, nothing created.
      const refused = await world.call("POST", "/pages", { body: { id: ID, title: "x", parentId: outside }, headers });
      expect(refused.status).toBe(404);
      expect(rowsWithId(ID)).toBe(0);

      // The owner makes it there; the confined agent replaying it learns nothing.
      expect((await create({ id: ID, title: "x", parentId: outside })).status).toBe(201);
      const replay = await world.call("POST", "/pages", { body: { id: ID, title: "x", parentId: outside }, headers });
      expect(replay.status).toBe(404);

      // Inside its tree it may.
      const inside = await world.call("POST", "/pages", { body: { id: ID_2, title: "y", parentId: root }, headers });
      expect(inside.status).toBe(201);
      expect(inside.body.data.page.id).toBe(ID_2);
    });

    it("a parent in the trash answers 409 page_in_trash, as without an id", async () => {
      const parent = await createPage({ title: "Parent" });
      expect((await world.call("DELETE", `/pages/${parent}`)).status).toBe(200);
      const res = await create({ id: ID, title: "x", parentId: parent });
      expect(res.status).toBe(409);
      expect(res.body.error?.code).toBe("page_in_trash");
      expect(rowsWithId(ID)).toBe(0);
    });
  });

  describe("a create without an id is unchanged (meetings-worker's, the app's today)", () => {
    it("gets a server-made id and the deterministic seed for it", async () => {
      const res = await world.call("POST", "/pages", {
        body: { title: "Standup — 15 Dec" },
        actor: AGENT,
      });
      expect(res.status).toBe(201);
      const id = res.body.data.page.id as string;
      expect(id).toMatch(/^pg_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/);
      const doc = await docOf(id);
      expect(doc.seq).toBe(1);
      expect(doc.containers).toEqual([{ id: `seed-${id.slice(3, 15)}`, children: ["paragraph"] }]);
      expect(toBase64(doc.state)).toBe(toBase64(seedUpdateForPage(id)));
    });

    it("two creates without an id make two pages", async () => {
      const a = await createPage({ title: "Same" });
      const b = await createPage({ title: "Same" });
      expect(a).not.toBe(b);
      expect(await childIds()).toEqual([a, b]);
    });
  });

  describe("a page left unseeded (seq 0) is seeded later with the same bytes", () => {
    it("POST …/seed writes the deterministic seed", async () => {
      // A page whose create-time seed failed: a row and no document.
      const repo = createPagesRepository(executorFor(world.database));
      const made = await repo.createPage({
        id: pageUuid(ID),
        orgId: ORG_A,
        parentId: null,
        kind: "page",
        title: "Unseeded",
        icon: null,
        position: "a0",
        actor: OWNER.subjectId,
        createdAt: new Date(),
      });
      expect(made.ok).toBe(true);
      expect((await docOf(ID)).seq).toBe(0);

      const seeded = await world.call("POST", `/pages/${ID}/seed`);
      expect(seeded.status).toBe(200);
      const doc = await docOf(ID);
      expect(doc.seq).toBe(1);
      expect(toBase64(doc.state)).toBe(toBase64(seedUpdateForPage(ID)));
    });
  });

  describe("a browser's offline seed and the server's are one root", () => {
    it("a tab that seeded the page itself and typed, then saved, leaves one root paragraph", async () => {
      // The browser made the page offline: its own seed, its own edit.
      const tab = new Y.Doc();
      Y.applyUpdate(tab, seedUpdateForPage(ID));
      const paragraph = (((tab.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlElement)
        .get(0)) as Y.XmlElement;
      const text = new Y.XmlText();
      text.insert(0, "written offline");
      paragraph.insert(0, [text]);

      // Back online: the create lands (the server seeds), then the whole local document is saved.
      expect((await create({ id: ID, title: "Offline" })).status).toBe(201);
      const saved = await world.call("POST", `/pages/${ID}/doc`, {
        body: { update: toBase64(Y.encodeStateAsUpdate(tab)) },
      });
      expect(saved.status).toBe(200);

      const doc = await docOf(ID);
      expect(doc.roots).toEqual(["blockGroup"]);
      expect(doc.containers).toEqual([{ id: "seed-0123456789ab", children: ["paragraph"] }]);
      const blocks = await world.call("GET", `/pages/${ID}/blocks`);
      expect(blocks.status).toBe(200);
      expect(JSON.stringify(blocks.body.data)).toContain("written offline");
      expect(blocks.body.data.blocks).toHaveLength(1);
    });
  });
});
