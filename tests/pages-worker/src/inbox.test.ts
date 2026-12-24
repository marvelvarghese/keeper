// KC-9: Keeper's own inbox — who gets an item (mentions in pages and
// comments, replies), never the actor or someone who cannot read the page,
// once per person, block and day for page mentions; and the routes.

import * as Y from "yjs";
import { BLOCKS_SCHEMA_VERSION } from "@saas/blocks/schema";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { getEditor } from "@pages-worker/doc/editor";
import { BILLING, BUILDER, createWorld, fromBase64, OUTSIDER, OWNER, toBase64, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createPage(): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title: "Trip plan" } });
  return res.body.data.page.id as string;
}

async function write(page: string, blocks: unknown[], actor: Actor = OWNER): Promise<void> {
  const got = await world.call("GET", `/pages/${page}/doc`, { actor });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(got.body.data.state as string));
  const before = Y.encodeStateVector(doc);
  (await getEditor()).blocksToYXmlFragment(blocks, doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  const res = await world.call("POST", `/pages/${page}/doc`, {
    actor,
    body: { update: toBase64(Y.encodeStateAsUpdate(doc, before)), schemaVersion: BLOCKS_SCHEMA_VERSION },
  });
  expect(res.status).toBe(200);
}

function mentionBlock(id: string, ...people: string[]) {
  return {
    id,
    type: "paragraph",
    content: ["Ask ", ...people.map((userId) => ({ type: "mention", props: { userId } })), " today"],
  };
}

async function inbox(actor: Actor, filter = "unread") {
  const res = await world.call("GET", `/inbox?filter=${filter}`, { actor });
  expect(res.status).toBe(200);
  return res.body.data as {
    items: Array<{ id: string; kind: string; pageId: string; blockId: string; actor: string; snippet: string; readAt: string | null }>;
    unreadCount: number;
  };
}

describe("page mentions", () => {
  test("a member newly mentioned gets one item; the actor and an outsider get none", async () => {
    const page = await createPage();
    await write(page, [mentionBlock("b1", BUILDER.subjectId, OWNER.subjectId, OUTSIDER.subjectId)]);
    const builder = await inbox(BUILDER);
    expect(builder.unreadCount).toBe(1);
    expect(builder.items[0]).toMatchObject({ kind: "mention", pageId: page, blockId: "b1", actor: OWNER.subjectId });
    expect(builder.items[0]!.snippet).toContain("Ask");
    expect((await inbox(OWNER)).items).toEqual([]);
    expect(world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_inbox_items WHERE user_id = ?").get(OUTSIDER.subjectId)).toEqual({ n: 0 });
  });

  test("editing around a mention, or removing and re-adding it the same day, makes no second item", async () => {
    const page = await createPage();
    await write(page, [mentionBlock("b1", BUILDER.subjectId)]);
    await write(page, [{ ...mentionBlock("b1", BUILDER.subjectId), content: ["Changed ", { type: "mention", props: { userId: BUILDER.subjectId } }] }]);
    await write(page, [{ id: "b1", type: "paragraph", content: "gone" }]);
    await write(page, [mentionBlock("b1", BUILDER.subjectId)]);
    expect((await inbox(BUILDER, "all")).items).toHaveLength(1);
    // Another block on the same page the same day is not news either (KC-9 review).
    await write(page, [mentionBlock("b1", BUILDER.subjectId), mentionBlock("b2", BUILDER.subjectId)]);
    expect((await inbox(BUILDER, "all")).items.map((i) => i.blockId)).toEqual(["b1"]);
  });
});

describe("comments", () => {
  test("a mention in a comment, and a reply, reach the right people", async () => {
    const page = await createPage();
    const first = await world.call("POST", `/pages/${page}/comments`, {
      actor: VIEWER,
      body: { blockId: "b1", body: `Can you check @[${BUILDER.subjectId}] and @[${VIEWER.subjectId}]?` },
    });
    expect(first.status).toBe(201);
    const thread = first.body.data.comment.id as string;
    expect((await inbox(BUILDER)).items.map((i) => i.kind)).toEqual(["comment"]);
    expect((await inbox(VIEWER)).items).toEqual([]);

    // BUILDER replies: VIEWER (who wrote in the thread) gets a reply; BUILDER nothing.
    await world.call("POST", `/pages/${page}/comments`, { actor: BUILDER, body: { threadId: thread, body: "On it" } });
    const viewer = await inbox(VIEWER);
    expect(viewer.items.map((i) => [i.kind, i.actor, i.snippet])).toEqual([["reply", BUILDER.subjectId, "On it"]]);
    expect((await inbox(BUILDER)).items).toHaveLength(1);

    // OWNER replies mentioning VIEWER: one item for VIEWER (a mention), one for BUILDER (a reply).
    await world.call("POST", `/pages/${page}/comments`, {
      actor: OWNER,
      body: { threadId: thread, body: `Thanks @[${VIEWER.subjectId}]` },
    });
    expect((await inbox(VIEWER)).items.map((i) => i.kind)).toEqual(["comment", "reply"]);
    expect((await inbox(BUILDER)).items.map((i) => i.kind)).toEqual(["reply", "comment"]);
  });

  test("a mention of someone who cannot read the page makes no item", async () => {
    const page = await createPage();
    await world.call("POST", `/pages/${page}/comments`, {
      body: { blockId: "b1", body: `@[${OUTSIDER.subjectId}] look` },
    });
    expect(world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_inbox_items").get()).toEqual({ n: 0 });
  });
});

describe("the routes", () => {
  test("read, archive, read-all; only one's own items", async () => {
    const page = await createPage();
    const other = await createPage();
    await write(page, [mentionBlock("b1", BUILDER.subjectId)]);
    await write(other, [mentionBlock("b1", BUILDER.subjectId)]);
    const { items } = await inbox(BUILDER);
    expect(items).toHaveLength(2);

    const read = await world.call("PATCH", `/inbox/${items[0]!.id}`, { actor: BUILDER, body: { read: true } });
    expect(read.status).toBe(200);
    expect(read.body.data.unreadCount).toBe(1);
    expect((await inbox(BUILDER, "unread")).items).toHaveLength(1);
    expect((await inbox(BUILDER, "all")).items).toHaveLength(2);

    expect((await world.call("PATCH", `/inbox/${items[1]!.id}`, { actor: VIEWER, body: { read: true } })).status).toBe(404);
    expect((await world.call("PATCH", `/inbox/${items[1]!.id}`, { actor: BUILDER, body: {} })).status).toBe(422);

    await world.call("PATCH", `/inbox/${items[1]!.id}`, { actor: BUILDER, body: { archived: true } });
    expect((await inbox(BUILDER, "archived")).items.map((i) => i.id)).toEqual([items[1]!.id]);
    expect((await inbox(BUILDER, "all")).items).toHaveLength(1);

    const third = await createPage();
    await write(third, [mentionBlock("b1", BUILDER.subjectId)]);
    const all = await world.call("POST", "/inbox/read-all", { actor: BUILDER });
    expect(all.status).toBe(200);
    expect((await inbox(BUILDER)).unreadCount).toBe(0);
  });

  test("an agent, an outsider and a bad filter are refused", async () => {
    const conn = (await world.call("POST", "/agent-connections", { body: { name: "Claude", access: "write" } })).body.data.connection.id;
    expect((await world.call("GET", "/inbox", { headers: { "x-agent-connection-id": conn } })).status).toBe(404);
    expect((await world.call("GET", "/inbox", { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("GET", "/inbox?filter=nope")).status).toBe(422);
    expect((await world.call("GET", "/inbox", { actor: BILLING })).status).toBe(200);
  });
});

describe("the review's findings (KC-9)", () => {
  test("pasting many blocks that mention someone makes one item", async () => {
    const page = await createPage();
    await write(page, Array.from({ length: 40 }, (_, i) => mentionBlock(`b${i}`, BUILDER.subjectId)));
    expect((await inbox(BUILDER, "all")).items).toHaveLength(1);
  });

  test("an agent does not notify the person it acts for", async () => {
    const page = await createPage();
    const conn = (await world.call("POST", "/agent-connections", { body: { name: "Claude", access: "write" } })).body.data.connection.id;
    const res = await world.call("POST", `/pages/${page}/blocks`, {
      headers: { "x-agent-connection-id": conn },
      body: { blocks: [{ type: "paragraph", content: [{ type: "mention", props: { userId: OWNER.subjectId } }, { type: "mention", props: { userId: BUILDER.subjectId } }] }] },
    });
    expect(res.status).toBe(201);
    expect((await inbox(OWNER, "all")).items).toEqual([]);
    expect((await inbox(BUILDER, "all")).items.map((i) => i.actor)).toEqual([conn]);
  });

  test("items on a page in the trash leave the list and the count", async () => {
    const page = await createPage();
    await write(page, [mentionBlock("b1", BUILDER.subjectId)]);
    expect((await inbox(BUILDER)).unreadCount).toBe(1);
    await world.call("DELETE", `/pages/${page}`);
    const after = await inbox(BUILDER);
    expect(after).toMatchObject({ unreadCount: 0, items: [] });
  });

  test("so do items on a page the member can't open any more (KR-28)", async () => {
    const [closed, open] = [await createPage(), await createPage()];
    await write(closed, [mentionBlock("b1", BUILDER.subjectId)]);
    await write(open, [mentionBlock("b2", BUILDER.subjectId)]);
    expect((await inbox(BUILDER)).unreadCount).toBe(2);
    await world.call("PUT", `/pages/${closed}/restriction`);
    const after = await inbox(BUILDER);
    expect([after.unreadCount, after.items.map((i) => i.pageId)]).toEqual([1, [open]]);
    const id = after.items[0]!.id;
    const patch = async (read: boolean) => (await world.call("PATCH", `/inbox/${id}`, { actor: BUILDER, body: { read } })).body.data.unreadCount;
    expect([await patch(true), await patch(false)]).toEqual([0, 1]);
  });
});
