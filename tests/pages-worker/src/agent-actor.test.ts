import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import {
  BUILDER,
  createWorld,
  fromBase64,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
  OUTSIDER,
  OWNER,
  pageUuid,
  toBase64,
  type Actor,
  type World,
} from "./harness.js";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createPage(
  body: Record<string, unknown> = {},
  actor: Actor = OWNER,
  org = ORG_A_PUBLIC,
  headers?: Record<string, string>,
): Promise<string> {
  const res = await world.call("POST", "/pages", {
    body,
    actor,
    org,
    ...(headers ? { headers } : {}),
  });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function createConn(
  body: Record<string, unknown>,
  actor: Actor = OWNER,
  org = ORG_A_PUBLIC,
): Promise<string> {
  const res = await world.call("POST", "/agent-connections", { body, actor, org });
  expect(res.status).toBe(201);
  return res.body.data.connection.id as string;
}

async function buildTextUpdate(pageId: string, text: string, actor: Actor = OWNER): Promise<string> {
  const got = await world.call("GET", `/pages/${pageId}/doc`, { actor });
  expect(got.status).toBe(200);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(got.body.data.state as string));
  const before = Y.encodeStateVector(doc);
  const frag = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  const group = frag.get(0) as Y.XmlElement;
  const container = group.get(0) as Y.XmlElement;
  const paragraph = container.get(0) as Y.XmlElement;
  const xmlText = new Y.XmlText();
  xmlText.insert(0, text);
  paragraph.insert(0, [xmlText]);
  return toBase64(Y.encodeStateAsUpdate(doc, before));
}

describe("agent actor resolution (KM-2)", () => {
  it("refuses 404 for malformed, missing, revoked, foreign-org, or another member's connection", async () => {
    const pageId = await createPage({ title: "A" });
    const ownerConn = await createConn({ name: "Owner Bot", access: "write" }, OWNER);
    const foreignConn = await createConn({ name: "Org B Bot", access: "write" }, OUTSIDER, ORG_B_PUBLIC);

    // Malformed header -> 404.
    expect(
      (await world.call("GET", `/pages/${pageId}`, { headers: { "x-agent-connection-id": "bad" } })).status,
    ).toBe(404);

    // Nonexistent connection -> 404.
    expect(
      (
        await world.call("GET", `/pages/${pageId}`, {
          headers: { "x-agent-connection-id": "agc_00000000000000000000000000000099" },
        })
      ).status,
    ).toBe(404);

    // Foreign org connection -> 404.
    expect(
      (
        await world.call("GET", `/pages/${pageId}`, {
          actor: OWNER,
          headers: { "x-agent-connection-id": foreignConn },
        })
      ).status,
    ).toBe(404);

    // Another member's connection -> 404.
    expect(
      (
        await world.call("GET", `/pages/${pageId}`, {
          actor: BUILDER,
          headers: { "x-agent-connection-id": ownerConn },
        })
      ).status,
    ).toBe(404);

    // Agents cannot manage /agent-connections -> 404.
    expect(
      (
        await world.call("GET", "/agent-connections", {
          actor: OWNER,
          headers: { "x-agent-connection-id": ownerConn },
        })
      ).status,
    ).toBe(404);

    // Valid owner connection -> 200.
    expect(
      (
        await world.call("GET", `/pages/${pageId}`, {
          actor: OWNER,
          headers: { "x-agent-connection-id": ownerConn },
        })
      ).status,
    ).toBe(200);

    // After revocation -> 404.
    await world.call("DELETE", `/agent-connections/${ownerConn}`, { actor: OWNER });
    expect(
      (
        await world.call("GET", `/pages/${pageId}`, {
          actor: OWNER,
          headers: { "x-agent-connection-id": ownerConn },
        })
      ).status,
    ).toBe(404);
  });
});

describe("read-only agent connection", () => {
  it("KD-12: may run a database query (a POST that only reads), but not write rows or values", async () => {
    const db = await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks" } });
    expect(db.status).toBe(201);
    const dbId = db.body.data.page.id as string;
    const row = await world.call("POST", `/databases/${dbId}/rows`, { body: { title: "One" } });
    expect(row.status).toBe(201);
    const readConn = await createConn({ name: "Reader", access: "read" }, OWNER);
    const headers = { "x-agent-connection-id": readConn };
    const queried = await world.call("POST", `/databases/${dbId}/query`, { body: { limit: 10 }, headers });
    expect(queried.status).toBe(200);
    expect(queried.body.data.rows).toHaveLength(1);
    expect((await world.call("POST", `/databases/${dbId}/rows`, { body: { title: "Two" }, headers })).status).toBe(404);
    expect((await world.call("POST", `/databases/${dbId}/properties`, { body: { name: "X", type: "text" }, headers })).status).toBe(404);
    expect((await world.call("POST", `/databases/${dbId}/views`, { body: { name: "V", type: "table" }, headers })).status).toBe(404);
    const rowId = row.body.data.page.id as string;
    expect((await world.call("PATCH", `/pages/${rowId}/values`, { body: {}, headers })).status).toBe(404);
  });

  it("KD-12: a read connection confined to another page tree cannot query a database outside it", async () => {
    const elsewhere = await createPage({ title: "Elsewhere" });
    const db = await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks" } });
    const dbId = db.body.data.page.id as string;
    const scoped = await createConn({ name: "Scoped", access: "read", rootPageId: elsewhere }, OWNER);
    const res = await world.call("POST", `/databases/${dbId}/query`, { body: {}, headers: { "x-agent-connection-id": scoped } });
    expect(res.status).toBe(404);
  });

  it("refuses every non-GET route with 404 while allowing GET routes", async () => {
    const pageId = await createPage({ title: "Doc" });
    const readConn = await createConn({ name: "Reader", access: "read" }, OWNER);
    const headers = { "x-agent-connection-id": readConn };

    // GET routes succeed.
    expect((await world.call("GET", "/pages", { headers })).status).toBe(200);
    expect((await world.call("GET", `/pages/${pageId}`, { headers })).status).toBe(200);
    expect((await world.call("GET", `/pages/${pageId}/doc`, { headers })).status).toBe(200);
    expect((await world.call("GET", `/pages/${pageId}/blocks`, { headers })).status).toBe(200);
    expect((await world.call("GET", "/trash", { headers })).status).toBe(200);
    expect((await world.call("GET", "/favorites", { headers })).status).toBe(200);
    expect((await world.call("GET", "/recents", { headers })).status).toBe(200);

    // Every non-GET route returns 404.
    const update = await buildTextUpdate(pageId, "blocked");
    expect((await world.call("POST", "/pages", { body: { title: "New" }, headers })).status).toBe(404);
    expect((await world.call("PATCH", `/pages/${pageId}`, { body: { title: "Edit" }, headers })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${pageId}`, { headers })).status).toBe(404);
    expect((await world.call("POST", `/pages/${pageId}/restore`, { headers })).status).toBe(404);
    expect((await world.call("POST", `/pages/${pageId}/doc`, { body: { update }, headers })).status).toBe(404);
    expect((await world.call("POST", `/pages/${pageId}/seed`, { headers })).status).toBe(404);
    expect((await world.call("PUT", `/favorites/${pageId}`, { headers })).status).toBe(404);
    expect((await world.call("DELETE", `/favorites/${pageId}`, { headers })).status).toBe(404);
    expect(
      (await world.call("POST", "/link-previews", { body: { url: "https://example.com" }, headers })).status,
    ).toBe(404);
  });
});

describe("confined agent connection (rootPageId)", () => {
  it("confines reads, lists, breadcrumbs, creates, moves, trash, favorites, recents, and files to the tree", async () => {
    const outerTop = await createPage({ title: "Outer Top" });
    const root = await createPage({ title: "Scoped Root", parentId: outerTop });
    const child = await createPage({ title: "Scoped Child", parentId: root });
    const sibling = await createPage({ title: "Sibling Outside", parentId: outerTop });

    // Favorite and visit both inside and outside pages as OWNER.
    await world.call("PUT", `/favorites/${sibling}`);
    await world.call("PUT", `/favorites/${child}`);
    await world.call("GET", `/pages/${sibling}`);
    await world.call("GET", `/pages/${child}`);

    // Trash an outside page and a child inside the tree.
    const trashedOutside = await createPage({ title: "Trashed Out", parentId: outerTop });
    const trashedInside = await createPage({ title: "Trashed In", parentId: root });
    await world.call("DELETE", `/pages/${trashedOutside}`);
    await world.call("DELETE", `/pages/${trashedInside}`);

    const conn = await createConn({ name: "Scoped", access: "write", rootPageId: root }, OWNER);
    const headers = { "x-agent-connection-id": conn };

    // Top-level list returns ONLY the root, with parentId masked so ancestors above root are not leaked.
    const topList = await world.call("GET", "/pages?parent=root", { headers });
    expect(topList.status).toBe(200);
    expect(topList.body.data.pages.map((p: { id: string }) => p.id)).toEqual([root]);
    expect(topList.body.data.pages[0].parentId).toBeNull();

    // Listing root's children works; listing outside parent returns 404.
    const rootChildren = await world.call("GET", `/pages?parent=${root}`, { headers });
    expect(rootChildren.status).toBe(200);
    expect(rootChildren.body.data.pages.map((p: { id: string }) => p.id)).toEqual([child]);
    expect((await world.call("GET", `/pages?parent=${outerTop}`, { headers })).status).toBe(404);

    // Breadcrumb on child strips ancestors above root.
    const childGet = await world.call("GET", `/pages/${child}`, { headers });
    expect(childGet.status).toBe(200);
    expect(childGet.body.data.breadcrumb.map((c: { id: string }) => c.id)).toEqual([root]);

    // Outside page reads/writes/favorites are all 404.
    expect((await world.call("GET", `/pages/${sibling}`, { headers })).status).toBe(404);
    expect((await world.call("GET", `/pages/${sibling}/doc`, { headers })).status).toBe(404);
    expect((await world.call("GET", `/pages/${sibling}/blocks`, { headers })).status).toBe(404);
    expect((await world.call("PATCH", `/pages/${sibling}`, { body: { title: "No" }, headers })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${sibling}`, { headers })).status).toBe(404);
    expect((await world.call("POST", `/pages/${sibling}/seed`, { headers })).status).toBe(404);
    expect((await world.call("PUT", `/favorites/${sibling}`, { headers })).status).toBe(404);
    expect((await world.call("DELETE", `/favorites/${sibling}`, { headers })).status).toBe(404);

    // Creating at top level or under outside parent -> 404; under root -> 201 with createdBy = agc_...
    expect((await world.call("POST", "/pages", { body: { title: "Top", parentId: null }, headers })).status).toBe(404);
    expect((await world.call("POST", "/pages", { body: { title: "Out", parentId: outerTop }, headers })).status).toBe(
      404,
    );
    const createdRes = await world.call("POST", "/pages", {
      body: { title: "Agent Child", parentId: root },
      headers,
    });
    expect(createdRes.status).toBe(201);
    expect(createdRes.body.data.page.createdBy).toBe(conn);

    // Moving child out of tree -> 404.
    expect((await world.call("PATCH", `/pages/${child}`, { body: { parentId: null }, headers })).status).toBe(404);
    expect((await world.call("PATCH", `/pages/${child}`, { body: { parentId: outerTop }, headers })).status).toBe(404);

    // Moving or trashing the root itself -> 404; renaming the root -> 200.
    expect((await world.call("PATCH", `/pages/${root}`, { body: { parentId: null }, headers })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${root}`, { headers })).status).toBe(404);
    expect((await world.call("PATCH", `/pages/${root}`, { body: { title: "Root Renamed" }, headers })).status).toBe(
      200,
    );

    // Trash, favorites, and recents are filtered to the confined tree.
    const trash = await world.call("GET", "/trash", { headers });
    expect(trash.body.data.pages.map((p: { id: string }) => p.id)).toEqual([trashedInside]);
    const favs = await world.call("GET", "/favorites", { headers });
    expect(favs.body.data.favorites.map((f: { page: { id: string } }) => f.page.id)).toEqual([child]);
    const recents = await world.call("GET", "/recents", { headers });
    expect(recents.body.data.recents.map((r: { page: { id: string } }) => r.page.id)).toEqual([child]);

    // When a human trashes rootPageId, the confined agent loses access to the entire subtree
    // and cannot permanently purge descendants.
    await world.call("DELETE", `/pages/${root}`, { actor: OWNER });
    expect((await world.call("GET", `/pages/${root}`, { headers })).status).toBe(404);
    expect((await world.call("GET", `/pages/${child}`, { headers })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${child}?permanent=1`, { headers })).status).toBe(404);
    const trashAfterRootTrashed = await world.call("GET", "/trash", { headers });
    expect(trashAfterRootTrashed.body.data.pages).toEqual([]);
  });
});

describe("agent version attribution and last_used_at throttling", () => {
  it("writes updated_by=agc_, a before-state version once, and an agent version", async () => {
    const pageId = await createPage({ title: "History Page" });
    // Human writes initial content.
    const humanUpdate = await buildTextUpdate(pageId, "Hello human");
    const m0 = await world.call("POST", `/pages/${pageId}/doc`, {
      actor: OWNER,
      body: { update: humanUpdate },
    });
    expect(m0.status).toBe(200);

    // Clear autosave version so we verify the agent write captures the before-state.
    world.database.db.prepare("DELETE FROM kp_page_versions").run();

    const conn = await createConn({ name: "Writer Bot", access: "write" }, OWNER);
    const headers = { "x-agent-connection-id": conn };

    // First agent write -> inserts before-state (autosave, actor=OWNER) + agent version (actor=agc_...).
    const agentUpdate1 = await buildTextUpdate(pageId, " + agent1");
    const m1 = await world.call("POST", `/pages/${pageId}/doc`, {
      actor: OWNER,
      headers,
      body: { update: agentUpdate1 },
    });
    expect(m1.status).toBe(200);

    const pageRow = world.database.db
      .prepare("SELECT updated_by FROM kp_pages WHERE id = ?")
      .get(pageUuid(pageId)) as { updated_by: string };
    expect(pageRow.updated_by).toBe(conn);

    const versionsAfter1 = world.database.db
      .prepare("SELECT actor, actor_type, reason FROM kp_page_versions WHERE page_id = ? ORDER BY created_at ASC")
      .all(pageUuid(pageId)) as Array<{ actor: string; actor_type: string; reason: string }>;
    expect(versionsAfter1).toEqual([
      { actor: OWNER.subjectId, actor_type: "user", reason: "autosave" },
      { actor: conn, actor_type: "agent", reason: "agent" },
    ]);

    // Second agent write immediately -> newest version already holds the state before write 2,
    // so only 1 new agent version is added (not a duplicate before-state).
    const agentUpdate2 = await buildTextUpdate(pageId, " + agent2");
    const m2 = await world.call("POST", `/pages/${pageId}/doc`, {
      actor: OWNER,
      headers,
      body: { update: agentUpdate2 },
    });
    expect(m2.status).toBe(200);

    const versionsAfter2 = world.database.db
      .prepare("SELECT actor, actor_type, reason FROM kp_page_versions WHERE page_id = ? ORDER BY created_at ASC")
      .all(pageUuid(pageId)) as Array<{ actor: string; actor_type: string; reason: string }>;
    expect(versionsAfter2).toHaveLength(3);
    expect(versionsAfter2[2]).toEqual({ actor: conn, actor_type: "agent", reason: "agent" });
  });

  it("touches last_used_at at most once per minute", async () => {
    const pageId = await createPage({ title: "Touch" });
    const conn = await createConn({ name: "Touch Bot", access: "read" }, OWNER);
    const headers = { "x-agent-connection-id": conn };

    const getLastUsed = () =>
      (
        world.database.db
          .prepare("SELECT last_used_at FROM kp_agent_connections")
          .get() as { last_used_at: string | null }
      ).last_used_at;

    expect(getLastUsed()).toBeNull();

    // First call sets last_used_at.
    await world.call("GET", `/pages/${pageId}`, { headers });
    const first = getLastUsed();
    expect(first).not.toBeNull();

    // Second call immediately does NOT overwrite last_used_at.
    await new Promise((r) => setTimeout(r, 15));
    await world.call("GET", `/pages/${pageId}`, { headers });
    expect(getLastUsed()).toBe(first);

    // Backdate last_used_at by 2 minutes; next call DOES update it.
    const twoMinAgo = new Date(Date.now() - 120_000).toISOString();
    world.database.db.prepare("UPDATE kp_agent_connections SET last_used_at = ?").run(twoMinAgo);
    await world.call("GET", `/pages/${pageId}`, { headers });
    const updated = getLastUsed();
    expect(updated).not.toBe(twoMinAgo);
  });
});
