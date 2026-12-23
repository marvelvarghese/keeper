import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { getEditor } from "@pages-worker/doc/editor";
import { purgeExpiredTrash } from "@pages-worker/trash/purge";
import { BUILDER, OUTSIDER, OWNER, VIEWER, Tab, createWorld, fromBase64, pageUuid, toBase64, type Actor, type World } from "./harness";

// keeper-blocks KB-4: synced blocks. One document shown on several pages,
// with access no wider than the pages that show it: a guest of one page reads
// it there and learns nothing of the others, a restricted page lends it to
// nobody else, and a forged id from a person or an agent reads nothing.

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const GUEST: Actor = { subjectId: "usr_00000000000000000000000000000009", subjectType: "user" };
const GUEST_EMAIL = "guest@example.com";

async function createPage(title: string, parentId?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

function orgOf(pageId: string): string {
  return (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(pageUuid(pageId)) as { org_id: string }).org_id;
}

function restrictToOwner(pageId: string) {
  const id = pageUuid(pageId);
  const org = orgOf(pageId);
  world.database.db
    .prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`)
    .run(id, org, OWNER.subjectId);
  grant(pageId, OWNER.subjectId, "full");
}

function grant(pageId: string, principal: string, role: string) {
  world.database.db
    .prepare(
      `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '2026-12-22', '2026-12-22')`,
    )
    .run(crypto.randomUUID(), orgOf(pageId), pageUuid(pageId), principal, role, OWNER.subjectId);
}

async function createSynced(originPageId: string, text = "Shared", actor: Actor = OWNER): Promise<string> {
  const res = await world.call("POST", "/synced-blocks", {
    actor,
    body: { originPageId, blocks: [{ type: "paragraph", content: text }] },
  });
  expect(res.status).toBe(201);
  return res.body.data.syncedBlock.id as string;
}

async function show(pageId: string, syncedId: string, actor: Actor = OWNER) {
  return world.call("POST", `/pages/${pageId}/blocks`, { actor, body: { blocks: [{ type: "syncedBlock", props: { syncedId } }] } });
}

function refsOf(syncedId: string): string[] {
  const hex = syncedId.slice(4);
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return (world.database.db.prepare(`SELECT page_id FROM kp_synced_refs WHERE synced_id = ? ORDER BY page_id`).all(uuid) as Array<{ page_id: string }>).map(
    (r) => r.page_id,
  );
}

async function textOf(syncedId: string, actor: Actor = OWNER, headers: Record<string, string> = {}): Promise<{ status: number; text?: string }> {
  const res = await world.call("GET", `/synced-blocks/${syncedId}/doc`, { actor, headers });
  if (res.status !== 200) return { status: res.status };
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(res.body.data.state));
  const editor = await getEditor();
  const blocks = editor.yXmlFragmentToBlocks(doc.getXmlFragment(PAGE_DOC_FRAGMENT)) as Array<{ content: Array<{ text: string }> }>;
  return { status: 200, text: blocks.map((b) => (b.content ?? []).map((c) => c.text).join("")).join("|") };
}

/** An edit to the synced document as a tab of `actor` would send it. */
async function editSynced(syncedId: string, text: string, actor: Actor = OWNER, headers: Record<string, string> = {}) {
  const res = await world.call("GET", `/synced-blocks/${syncedId}/doc`, { actor: OWNER });
  const tab = new Tab();
  tab.receive(res.body.data.state);
  tab.type(0, text);
  return world.call("POST", `/synced-blocks/${syncedId}/doc`, {
    actor,
    headers,
    body: { update: toBase64(tab.takeUpdate()), stateVector: toBase64(tab.stateVector()), schemaVersion: 6 },
  });
}

describe("synced blocks (KB-4)", () => {
  it("one edit shows on the three pages that hold it; references follow the pages' documents", async () => {
    const a = await createPage("A");
    const b = await createPage("B");
    const c = await createPage("C");
    const syn = await createSynced(a, "Shared");
    expect(syn).toMatch(/^syn_[0-9a-f]{32}$/);
    for (const page of [a, b, c]) expect((await show(page, syn)).status).toBe(201);
    expect(refsOf(syn)).toEqual([a, b, c].map(pageUuid).sort());

    expect((await editSynced(syn, " and edited")).status).toBe(200);
    // Every page shows the one document: there is nothing per page to update.
    expect(await textOf(syn)).toEqual({ status: 200, text: "Shared and edited" });

    // The page needs schema version 6 to hold it.
    expect((await world.call("GET", `/pages/${b}/doc`)).body.data.schemaVersion).toBe(6);

    // GET …/synced-blocks/{id}: the pages showing it, the origin first.
    const meta = await world.call("GET", `/synced-blocks/${syn}`);
    expect(meta.status).toBe(200);
    expect(meta.body.data.pages.map((p: { id: string }) => p.id)[0]).toBe(a);
    expect(meta.body.data.pages).toHaveLength(3);
    expect(meta.body.data.canEdit).toBe(true);

    // Deleting the block from page C drops C's reference, nothing else.
    const blocks = await world.call("GET", `/pages/${c}/blocks`);
    const blockId = (blocks.body.data.blocks as Array<{ id: string; type: string }>).find((x) => x.type === "syncedBlock")!.id;
    expect((await world.call("DELETE", `/pages/${c}/blocks/${encodeURIComponent(blockId)}`)).status).toBe(200);
    expect(refsOf(syn)).toEqual([a, b].map(pageUuid).sort());
  });

  it("get_page's content carries a synced block's content for a reader who may see it", async () => {
    const a = await createPage("A");
    const syn = await createSynced(a, "Inside");
    await show(a, syn);
    const content = await world.call("GET", `/pages/${a}/content`);
    const block = (content.body.data.blocks as Array<{ type: string; syncedContent?: Array<{ content: Array<{ text: string }> }> }>).find(
      (x) => x.type === "syncedBlock",
    )!;
    expect(block.syncedContent?.[0]?.content[0]?.text).toBe("Inside");
  });

  it("a guest of one page reads it there, cannot edit it with view, and is not told of the other pages", async () => {
    const open = await createPage("Open");
    const secret = await createPage("Secret");
    restrictToOwner(secret);
    const syn = await createSynced(secret, "Shared");
    await show(secret, syn);
    await show(open, syn);
    grant(open, `email:${GUEST_EMAIL}`, "view");
    const asGuest = { "x-actor-email": GUEST_EMAIL };

    expect(await textOf(syn, GUEST, asGuest)).toEqual({ status: 200, text: "Shared" });
    const meta = await world.call("GET", `/synced-blocks/${syn}`, { actor: GUEST, headers: asGuest });
    expect(meta.status).toBe(200);
    expect(meta.body.data.pages.map((p: { id: string }) => p.id)).toEqual([open]);
    expect(meta.body.data.canEdit).toBe(false);
    expect((await editSynced(syn, "!", GUEST, asGuest)).status).toBe(403);

    // Without the grant, nothing.
    expect((await textOf(syn, OUTSIDER)).status).toBe(404);
    expect((await textOf(syn, GUEST)).status).toBe(404);
  });

  it("a synced block made on a restricted page is read by nobody the page is not shared with", async () => {
    const secret = await createPage("Secret");
    restrictToOwner(secret);
    const syn = await createSynced(secret, "Classified");
    await show(secret, syn);
    expect((await textOf(syn, BUILDER)).status).toBe(404);
    expect((await world.call("GET", `/synced-blocks/${syn}`, { actor: BUILDER })).status).toBe(404);
    expect((await editSynced(syn, "x", BUILDER)).status).toBe(404);
    // A viewer of the workspace who can open a page showing it reads it; and cannot edit.
    const open = await createPage("Open");
    await show(open, syn);
    expect(await textOf(syn, VIEWER)).toEqual({ status: 200, text: "Classified" });
    expect((await editSynced(syn, "x", VIEWER)).status).toBe(403);
    // Moving the only open page to the trash takes the access with it.
    expect((await world.call("DELETE", `/pages/${open}`)).status).toBe(200);
    expect((await textOf(syn, VIEWER)).status).toBe(404);
  });

  it("a forged reference reads nothing: the merge does not record it, and the content says no access", async () => {
    const secret = await createPage("Secret");
    restrictToOwner(secret);
    const syn = await createSynced(secret, "Classified");
    await show(secret, syn);
    const mine = await createPage("Mine");
    // The builder pastes the id into a page they can edit.
    expect((await show(mine, syn, BUILDER)).status).toBe(201);
    expect(refsOf(syn)).toEqual([pageUuid(secret)]);
    expect((await textOf(syn, BUILDER)).status).toBe(404);
    const content = await world.call("GET", `/pages/${mine}/content`, { actor: BUILDER });
    const block = (content.body.data.blocks as Array<{ type: string; syncedAccess?: string; syncedContent?: unknown }>).find(
      (x) => x.type === "syncedBlock",
    )!;
    expect(block.syncedAccess).toBe("none");
    expect(block.syncedContent).toBeUndefined();
    // KG-17: nor through many pages at once.
    const many = await world.call("POST", "/readable-pages", { actor: BUILDER, body: { pageIds: [mine, secret], content: true } });
    expect(many.body.data).toEqual({ pages: [{ pageId: mine, blocks: content.body.data.blocks, title: "Mine", kind: "page", databaseId: null, seq: content.body.data.seq, trashed: false }], failed: 0 });
    expect(JSON.stringify(many.body)).not.toContain("Classified");

    // An id of another workspace, or a malformed one, names nothing.
    expect((await world.call("GET", `/synced-blocks/${syn}/doc`, { actor: OUTSIDER, org: "org_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb" })).status).toBe(404);
    expect((await world.call("GET", `/synced-blocks/syn_zz/doc`)).status).toBe(404);
  });

  it("review: a forged reference stays refused when someone who can read it later saves the page", async () => {
    const secret = await createPage("Secret");
    restrictToOwner(secret);
    const syn = await createSynced(secret, "Classified");
    await show(secret, syn);
    const shared = await createPage("Shared");
    // The builder, who cannot read it, puts it in a page both can edit.
    expect((await show(shared, syn, BUILDER)).status).toBe(201);
    // The owner, who can read it, then edits that page.
    expect((await world.call("POST", `/pages/${shared}/blocks`, { body: { blocks: [{ type: "paragraph", content: "owner edit" }] } })).status).toBe(201);
    expect(refsOf(syn)).toEqual([pageUuid(secret)]);
    expect((await textOf(syn, BUILDER)).status).toBe(404);
    expect((await textOf(syn, VIEWER)).status).toBe(404);
    // The owner putting it there themself, as a new block, is a real reference.
    expect((await show(shared, syn)).status).toBe(201);
    expect(refsOf(syn)).toEqual([pageUuid(secret), pageUuid(shared)].sort());
  });

  it("review: a page made with a synced block's id gets a document of its own", async () => {
    const secret = await createPage("Secret");
    restrictToOwner(secret);
    const syn = await createSynced(secret, "Classified");
    await show(secret, syn);
    // A client may choose a page's id (KN-1); this one is the synced block's.
    const made = await world.call("POST", "/pages", { actor: BUILDER, body: { id: `pg_${syn.slice(4)}`, title: "Hijack" } });
    expect(made.status).toBe(201);
    {
      const page = made.body.data.page.id as string;
      const tab = new Tab();
      tab.receive((await world.call("GET", `/pages/${page}/doc`, { actor: BUILDER })).body.data.state);
      expect(JSON.stringify(await tab.blocks())).not.toContain("Classified");
      tab.type(0, "overwrite");
      await world.call("POST", `/pages/${page}/doc`, { actor: BUILDER, body: { update: toBase64(tab.takeUpdate()), stateVector: toBase64(tab.stateVector()) } });
      expect((await world.call("GET", `/pages/${page}/versions`, { actor: BUILDER })).body.data?.versions?.length ?? 0).toBeLessThanOrEqual(1);
    }
    expect(await textOf(syn)).toEqual({ status: 200, text: "Classified" });
  });

  it("review: the origin page lends access only until a page shows the block", async () => {
    const origin = await createPage("Origin");
    const other = await createPage("Other");
    restrictToOwner(other);
    const syn = await createSynced(origin, "Moved");
    // Before any page shows it, the origin's readers may read it (its maker inserts it there).
    expect((await textOf(syn, VIEWER)).status).toBe(200);
    await show(other, syn);
    // Shown only on a restricted page now: the origin's readers no longer read it.
    expect((await textOf(syn, VIEWER)).status).toBe(404);
    expect((await textOf(syn)).status).toBe(200);
  });

  it("an agent confined to a subtree reads only synced blocks shown inside it", async () => {
    const root = await createPage("Agent root");
    const inside = await createPage("Inside", root);
    const outside = await createPage("Outside");
    const synOut = await createSynced(outside, "Out");
    await show(outside, synOut);
    const synIn = await createSynced(inside, "In");
    await show(inside, synIn);
    const conn = await world.call("POST", "/agent-connections", { body: { name: "Scoped", access: "write", rootPageId: root } });
    expect(conn.status).toBe(201);
    const headers = { "x-agent-connection-id": conn.body.data.connection.id as string };
    expect((await textOf(synIn, OWNER, headers)).status).toBe(200);
    expect((await textOf(synOut, OWNER, headers)).status).toBe(404);
    // Its forged reference inside its tree is not recorded either.
    expect((await show(inside, synOut, OWNER)).status).toBe(201); // the owner, unconfined, may
    const forged = await world.call("POST", `/pages/${inside}/blocks`, {
      headers,
      body: { blocks: [{ type: "syncedBlock", props: { syncedId: synOut } }] },
    });
    expect(forged.status).toBe(201);
    // The owner's reference from `inside` counts: the agent can now read it there, and only through that page.
    expect((await textOf(synOut, OWNER, headers)).status).toBe(200);
  });

  it("making one needs edit access to the page it is made on", async () => {
    const page = await createPage("P");
    expect((await world.call("POST", "/synced-blocks", { actor: VIEWER, body: { originPageId: page } })).status).toBe(404);
    expect((await world.call("POST", "/synced-blocks", { body: { originPageId: "pg_nope" } })).status).toBe(422);
    const nested = await world.call("POST", "/synced-blocks", {
      body: { originPageId: page, blocks: [{ type: "syncedBlock", props: { syncedId: "syn_00000000000000000000000000000000" } }] },
    });
    expect(nested.status).toBe(422);
    // With no blocks it starts as one empty paragraph, already stored.
    const empty = await world.call("POST", "/synced-blocks", { body: { originPageId: page } });
    expect(empty.status).toBe(201);
    const doc = await world.call("GET", `/synced-blocks/${empty.body.data.syncedBlock.id}/doc`);
    expect(doc.body.data.seq).toBe(1);
  });

  it("a synced block no page has shown for 30 days is purged with its document", async () => {
    const a = await createPage("A");
    const kept = await createSynced(a, "Kept");
    await show(a, kept);
    const dropped = await createSynced(a, "Dropped");
    // Never shown: orphaned from the start.
    const now = new Date();
    const soon = await purgeExpiredTrash(world.env, now);
    expect(soon.syncedPurged).toBeUndefined();
    const later = await purgeExpiredTrash(world.env, new Date(now.getTime() + 31 * 24 * 60 * 60 * 1000));
    expect(later.syncedPurged).toBe(1);
    expect((await world.call("GET", `/synced-blocks/${dropped}/doc`)).status).toBe(404);
    expect((await world.call("GET", `/synced-blocks/${kept}/doc`)).status).toBe(200);
  });
});
