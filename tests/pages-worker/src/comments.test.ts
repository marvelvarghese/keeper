// KC-6: comments on a page's blocks — threads, replies, edits, deletes,
// resolve and reopen — with the real router, repository, policy engine and
// every migration on SQLite.

import { BILLING, BUILDER, createWorld, ORG_B_PUBLIC, OUTSIDER, OWNER, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createPage(): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title: "Trip plan" } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function comment(page: string, body: Record<string, unknown>, actor: Actor = OWNER) {
  return world.call("POST", `/pages/${page}/comments`, { body, actor });
}

async function threads(page: string, state = "open", actor: Actor = OWNER) {
  const res = await world.call("GET", `/pages/${page}/comments?state=${state}`, { actor });
  expect(res.status).toBe(200);
  return res.body.data.threads as Array<{
    id: string;
    blockId: string;
    resolvedAt: string | null;
    resolvedBy: string | null;
    comments: Array<{ id: string; author: string; body: string; deleted: boolean; editedAt: string | null }>;
  }>;
}

function events(): Array<{ type: string; payload: string }> {
  return world.database.db
    .prepare("SELECT type, payload FROM events_event_log WHERE type LIKE 'comment.%' ORDER BY occurred_at, rowid")
    .all() as Array<{ type: string; payload: string }>;
}

describe("threads", () => {
  test("a comment starts a thread on a block, a reply joins it on that block, and both are listed in order", async () => {
    const page = await createPage();
    const first = await comment(page, { blockId: "block-1", body: "  Check the dates  " });
    expect(first.status).toBe(201);
    const c1 = first.body.data.comment;
    expect(c1).toMatchObject({ blockId: "block-1", body: "Check the dates", author: OWNER.subjectId, deleted: false });
    expect(c1.threadId).toBe(c1.id);
    expect(c1.id).toMatch(/^cmt_[0-9a-f]{32}$/);

    const reply = await comment(page, { threadId: c1.id, blockId: "ignored", body: "Done @[usr_00000000000000000000000000000001]" }, BUILDER);
    expect(reply.status).toBe(201);
    expect(reply.body.data.comment).toMatchObject({ threadId: c1.id, blockId: "block-1", author: BUILDER.subjectId });

    const second = await comment(page, { blockId: "block-2", body: "Another" });
    const list = await threads(page);
    expect(list.map((t) => [t.id, t.blockId, t.comments.length])).toEqual([
      [c1.id, "block-1", 2],
      [second.body.data.comment.id, "block-2", 1],
    ]);
    expect(events().map((e) => e.type)).toEqual(["comment.created", "comment.created", "comment.created"]);
    // Events carry ids, never the words.
    expect(events().every((e) => !e.payload.includes("Check the dates"))).toBe(true);
  });

  test("a reply must name a thread's first comment on this page", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "first" })).body.data.comment;
    const r1 = (await comment(page, { threadId: c1.id, body: "reply" })).body.data.comment;
    expect((await comment(page, { threadId: r1.id, body: "reply to a reply" })).status).toBe(422);
    const other = await createPage();
    const elsewhere = await comment(other, { threadId: c1.id, body: "wrong page" });
    expect(elsewhere.status).toBe(404);
    expect(elsewhere.body.error?.code).toBe("comment_not_found");
  });

  test("bodies are 1 to 4000 characters and a block id is required for a new thread", async () => {
    const page = await createPage();
    expect((await comment(page, { blockId: "b", body: "   " })).status).toBe(422);
    expect((await comment(page, { blockId: "b", body: "x".repeat(4001) })).status).toBe(422);
    expect((await comment(page, { blockId: "b", body: "x".repeat(4000) })).status).toBe(201);
    expect((await comment(page, { body: "no block" })).status).toBe(422);
    expect((await comment(page, { blockId: "b", body: "x", threadId: "nope" })).status).toBe(422);
  });
});

describe("resolve and reopen", () => {
  test("resolving sets resolved_at on the first comment; the thread moves between open and resolved", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "first" })).body.data.comment;
    const resolved = await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { resolved: true }, actor: VIEWER });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.thread).toMatchObject({ id: c1.id, resolvedBy: VIEWER.subjectId });
    expect(await threads(page, "open")).toEqual([]);
    expect((await threads(page, "resolved")).map((t) => t.id)).toEqual([c1.id]);

    // Resolving again changes nothing and writes no event.
    await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { resolved: true } });
    const reopened = await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { resolved: false } });
    expect(reopened.body.data.thread.resolvedAt).toBeNull();
    expect((await threads(page, "open")).map((t) => t.id)).toEqual([c1.id]);
    expect((await threads(page, "all")).length).toBe(1);
    expect(events().map((e) => e.type)).toEqual(["comment.created", "comment.resolved", "comment.reopened"]);
  });

  test("a reply cannot resolve the thread, and the request says one thing at a time", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "first" })).body.data.comment;
    const r1 = (await comment(page, { threadId: c1.id, body: "reply" })).body.data.comment;
    expect((await world.call("PATCH", `/pages/${page}/comments/${r1.id}`, { body: { resolved: true } })).status).toBe(422);
    expect((await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { resolved: true, body: "x" } })).status).toBe(422);
    expect((await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: {} })).status).toBe(422);
    expect((await world.call("GET", `/pages/${page}/comments?state=closed`)).status).toBe(422);
  });
});

describe("edit and delete", () => {
  test("only the author edits", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "typo" }, BUILDER)).body.data.comment;
    const byOwner = await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { body: "changed" }, actor: OWNER });
    expect(byOwner.status).toBe(404);
    const byAuthor = await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { body: "fixed" }, actor: BUILDER });
    expect(byAuthor.status).toBe(200);
    expect(byAuthor.body.data.comment).toMatchObject({ body: "fixed" });
    expect(byAuthor.body.data.comment.editedAt).not.toBeNull();
  });

  test("the author, an owner or an admin deletes; the row stays as deleted and cannot be edited", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "mine" }, VIEWER)).body.data.comment;
    const c2 = (await comment(page, { threadId: c1.id, body: "builder's" }, BUILDER)).body.data.comment;
    // Another builder-level member may not delete someone else's comment: a viewer here.
    expect((await world.call("DELETE", `/pages/${page}/comments/${c2.id}`, { actor: VIEWER })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${page}/comments/${c1.id}`, { actor: VIEWER })).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${page}/comments/${c2.id}`, { actor: OWNER })).status).toBe(200);
    const [thread] = await threads(page);
    expect(thread!.comments.map((c) => [c.deleted, c.body])).toEqual([
      [true, ""],
      [true, ""],
    ]);
    expect((await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { body: "back" }, actor: VIEWER })).status).toBe(404);
  });
});

describe("who may comment", () => {
  test("a viewer comments but cannot edit the page; a billing admin reads but cannot comment", async () => {
    const page = await createPage();
    expect((await comment(page, { blockId: "b", body: "from a viewer" }, VIEWER)).status).toBe(201);
    expect((await comment(page, { blockId: "b", body: "from billing" }, BILLING)).status).toBe(404);
    expect((await threads(page, "open", BILLING)).length).toBe(1);
  });

  test("a member of another workspace gets 404 for everything", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "private" })).body.data.comment;
    expect((await world.call("GET", `/pages/${page}/comments`, { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("GET", `/pages/${page}/comments`, { actor: OUTSIDER, org: ORG_B_PUBLIC })).status).toBe(404);
    expect((await comment(page, { blockId: "b", body: "x" }, OUTSIDER)).status).toBe(404);
    expect((await world.call("PATCH", `/pages/${page}/comments/${c1.id}`, { body: { resolved: true }, actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${page}/comments/${c1.id}`, { actor: OUTSIDER })).status).toBe(404);
  });

  test("an agent comments with a write connection inside its tree, never with a read one", async () => {
    const page = await createPage();
    const write = (await world.call("POST", "/agent-connections", { body: { name: "Claude", access: "write" } })).body.data.connection.id;
    const read = (await world.call("POST", "/agent-connections", { body: { name: "Reader", access: "read" } })).body.data.connection.id;
    const byAgent = await world.call("POST", `/pages/${page}/comments`, {
      body: { blockId: "b", body: "agent note" },
      headers: { "x-agent-connection-id": write },
    });
    expect(byAgent.status).toBe(201);
    expect(byAgent.body.data.comment).toMatchObject({ author: write, authorType: "agent" });
    const byReader = await world.call("POST", `/pages/${page}/comments`, {
      body: { blockId: "b", body: "nope" },
      headers: { "x-agent-connection-id": read },
    });
    expect(byReader.status).toBe(404);
    const readerList = await world.call("GET", `/pages/${page}/comments`, { headers: { "x-agent-connection-id": read } });
    expect(readerList.status).toBe(200);
  });

  test("a page in the trash takes no new comments but its threads stay readable", async () => {
    const page = await createPage();
    await comment(page, { blockId: "b", body: "before" });
    await world.call("DELETE", `/pages/${page}`);
    const res = await comment(page, { blockId: "b", body: "after" });
    expect(res.status).toBe(409);
    expect((await threads(page)).length).toBe(1);
  });
});

describe("the review's findings (KC-6)", () => {
  test("a flooded thread cannot crowd the others out: a thread takes 500 comments, and lists show 100 of each", async () => {
    const page = await createPage();
    const flooded = (await comment(page, { blockId: "b1", body: "first" }, VIEWER)).body.data.comment;
    const other = (await comment(page, { blockId: "b2", body: "other" })).body.data.comment;
    const insert = world.database.db.prepare(
      `INSERT INTO kp_comments (id, org_id, page_id, block_id, thread_id, author, author_type, body, created_at)
       SELECT lower(hex(randomblob(16))), org_id, page_id, block_id, thread_id, author, author_type, 'spam', created_at
       FROM kp_comments WHERE thread_id = id AND block_id = 'b1'`,
    );
    for (let i = 0; i < 498; i++) insert.run();
    expect((await comment(page, { threadId: flooded.id, body: "499th" }, VIEWER)).status).toBe(201);
    const full = await comment(page, { threadId: flooded.id, body: "501st" }, VIEWER);
    expect(full.status).toBe(409);
    expect(full.body.error?.code).toBe("thread_full");

    const res = await world.call("GET", `/pages/${page}/comments`);
    const listed = res.body.data.threads as Array<{ id: string; commentCount: number; comments: unknown[] }>;
    expect(listed.map((t) => t.id).sort()).toEqual([flooded.id, other.id].sort());
    const big = listed.find((t) => t.id === flooded.id)!;
    expect(big.commentCount).toBe(500);
    expect(big.comments).toHaveLength(100);
    expect(res.body.data).toMatchObject({ threadCount: 2, truncated: false });
  });

  test("a block id is the editor's kind of id", async () => {
    const page = await createPage();
    for (const blockId of ["has space", "<script>", "a".repeat(129), "x/y"]) {
      expect((await comment(page, { blockId, body: "x" })).status).toBe(422);
    }
    expect((await comment(page, { blockId: "seed-0123456789ab", body: "x" })).status).toBe(201);
    expect((await comment(page, { blockId: "4f1b2c3d-1111-4222-8333-944455556666", body: "x" })).status).toBe(201);
  });

  test("a delete is recorded, ids only, once", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "secret words" }, BUILDER)).body.data.comment;
    await world.call("DELETE", `/pages/${page}/comments/${c1.id}`, { actor: OWNER });
    await world.call("DELETE", `/pages/${page}/comments/${c1.id}`, { actor: OWNER });
    const deletes = events().filter((e) => e.type === "comment.deleted");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.payload).not.toContain("secret words");
    const audit = world.database.db
      .prepare("SELECT description FROM events_audit_entries WHERE description LIKE 'Deleted a comment%'")
      .all() as Array<{ description: string }>;
    expect(audit.map((a) => a.description)).toEqual([`Deleted a comment by ${BUILDER.subjectId} on "Trip plan"`]);
  });

  test("a trashed page's comments cannot be deleted", async () => {
    const page = await createPage();
    const c1 = (await comment(page, { blockId: "b", body: "x" })).body.data.comment;
    await world.call("DELETE", `/pages/${page}`);
    const res = await world.call("DELETE", `/pages/${page}/comments/${c1.id}`);
    expect(res.status).toBe(409);
  });
});
