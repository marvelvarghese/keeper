// KC-4: a page's history — list, read, restore. A restore is written on
// copies with the editor's minimal-change write, merged with reason
// `restore`, keeps the state before it, and can itself be undone.

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { getEditor } from "@pages-worker/doc/editor";
import { createWorld, fromBase64, ORG_A_PUBLIC, OUTSIDER, OWNER, toBase64, VIEWER, type World } from "./harness.js";

let world: World;
let broadcasts: number;

beforeEach(() => {
  world = createWorld();
  broadcasts = 0;
  (world.env as { SYNC_WORKER?: Fetcher }).SYNC_WORKER = {
    fetch: async () => {
      broadcasts += 1;
      return new Response(null, { status: 204 });
    },
  } as unknown as Fetcher;
});

afterEach(() => world.close());

/** A block of every type the editor has, inline page links included. */
const EVERY_BLOCK = [
  { type: "heading", props: { level: 2 }, content: "Plan" },
  { type: "paragraph", content: ["See ", { type: "pageLink", props: { pageId: "pg_11111111111111111111111111111111" } }, " now"] },
  { type: "callout", props: { emoji: "🚀", backgroundColor: "blue" }, content: "Launch" },
  { type: "bookmark", props: { url: "https://example.com/docs", title: "Docs", description: "Home", siteName: "Example" } },
  { type: "codeBlock", props: { language: "mermaid" }, content: "graph TD; A-->B" },
  { type: "quote", content: "Said once" },
  { type: "bulletListItem", content: "One" },
  { type: "numberedListItem", content: "Two" },
  { type: "checkListItem", props: { checked: true }, content: "Done" },
  { type: "toggleListItem", content: "More" },
  { type: "divider" },
  { type: "image", props: { url: "https://example.com/a.png", name: "a.png" } },
  { type: "video", props: { url: "https://example.com/a.mp4", name: "a.mp4" } },
  { type: "audio", props: { url: "https://example.com/a.mp3", name: "a.mp3" } },
  { type: "file", props: { url: "https://example.com/a.pdf", name: "a.pdf" } },
  {
    type: "table",
    content: { type: "tableContent", rows: [{ cells: ["a", "b"] }, { cells: ["c", "d"] }] },
  },
];

async function createPage(): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title: "History" } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function createConn(access: "read" | "write", rootPageId?: string): Promise<string> {
  const res = await world.call("POST", "/agent-connections", {
    body: { name: "Claude", access, ...(rootPageId ? { rootPageId } : {}) },
  });
  expect(res.status).toBe(201);
  return res.body.data.connection.id as string;
}

/** Write exactly `blocks` into the page, as a person's save. */
async function writeBlocks(page: string, blocks: unknown[]): Promise<void> {
  const got = await world.call("GET", `/pages/${page}/doc`);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(got.body.data.state as string));
  const before = Y.encodeStateVector(doc);
  (await getEditor()).blocksToYXmlFragment(blocks, doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  const res = await world.call("POST", `/pages/${page}/doc`, { body: { update: toBase64(Y.encodeStateAsUpdate(doc, before)) } });
  expect(res.status).toBe(200);
}

/** The page's blocks — type, text and props — in order, without ids. */
async function outline(page: string): Promise<string[]> {
  const res = await world.call("GET", `/pages/${page}/blocks`);
  return (res.body.data.blocks as Array<{ type: string; text: string; depth: number; props: Record<string, unknown> }>).map(
    (b) => `${b.depth}:${b.type}:${b.text}:${JSON.stringify(b.props)}`,
  );
}

async function versions(page: string, actor = OWNER) {
  const res = await world.call("GET", `/pages/${page}/versions`, { actor });
  expect(res.status).toBe(200);
  return res.body.data.versions as Array<{ id: string; actor: string; actorType: string; reason: string; createdAt: string }>;
}

describe("GET …/versions", () => {
  test("lists newest first with who and why, an agent's under its connection", async () => {
    const page = await createPage();
    await writeBlocks(page, [{ type: "paragraph", content: "by a person" }]);
    const conn = await createConn("write");
    const appended = await world.call("POST", `/pages/${page}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "by an agent" }] },
      headers: { "x-agent-connection-id": conn },
    });
    expect(appended.status).toBe(201);

    const list = await versions(page);
    expect(list[0]).toMatchObject({ actor: conn, actorType: "agent", reason: "agent" });
    expect(list.some((v) => v.actor === OWNER.subjectId && v.reason === "autosave")).toBe(true);
    for (let i = 1; i < list.length; i++) expect(list[i - 1]!.createdAt >= list[i]!.createdAt).toBe(true);
    expect(list.every((v) => /^ver_[0-9a-f]{32}$/.test(v.id))).toBe(true);
  });

  test("pages by cursor, and refuses a bad cursor or limit", async () => {
    const page = await createPage();
    const conn = await createConn("write");
    for (let i = 0; i < 5; i++) {
      const res = await world.call("POST", `/pages/${page}/blocks`, {
        body: { blocks: [{ type: "paragraph", content: `line ${i}` }] },
        headers: { "x-agent-connection-id": conn },
      });
      expect(res.status).toBe(201);
    }
    const all = await versions(page);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : "?limit=2";
      const res = await world.call("GET", `/pages/${page}/versions${query}`);
      expect(res.status).toBe(200);
      seen.push(...(res.body.data.versions as Array<{ id: string }>).map((v) => v.id));
      cursor = res.body.data.nextCursor as string | null;
    } while (cursor);
    expect(seen).toEqual(all.map((v) => v.id));

    expect((await world.call("GET", `/pages/${page}/versions?cursor=nope`)).status).toBe(422);
    expect((await world.call("GET", `/pages/${page}/versions?limit=0`)).status).toBe(422);
    expect((await world.call("GET", `/pages/${page}/versions?limit=101`)).status).toBe(422);
  });

  test("a viewer lists and reads; an outsider gets 404", async () => {
    const page = await createPage();
    await writeBlocks(page, [{ type: "paragraph", content: "x" }]);
    const [first] = await versions(page, VIEWER);
    const read = await world.call("GET", `/pages/${page}/versions/${first!.id}`, { actor: VIEWER });
    expect(read.status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/versions`, { actor: OUTSIDER })).status).toBe(404);
    expect((await world.call("GET", `/pages/${page}/versions/${first!.id}`, { actor: OUTSIDER })).status).toBe(404);
  });
});

describe("GET …/versions/{ver}", () => {
  test("returns the version's state, and 404 for another page's version or a bad id", async () => {
    const page = await createPage();
    await writeBlocks(page, [{ type: "paragraph", content: "kept" }]);
    const [first] = await versions(page);
    const read = await world.call("GET", `/pages/${page}/versions/${first!.id}`);
    expect(read.body.data.version.id).toBe(first!.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fromBase64(read.body.data.state as string));
    expect(doc.getXmlFragment(PAGE_DOC_FRAGMENT).toString()).toContain("kept");

    const other = await createPage();
    const elsewhere = await world.call("GET", `/pages/${other}/versions/${first!.id}`);
    expect(elsewhere.status).toBe(404);
    expect(elsewhere.body.error?.code).toBe("version_not_found");
    expect((await world.call("GET", `/pages/${page}/versions/ver_nope`)).status).toBe(404);
  });
});

describe("POST …/versions/{ver}/restore", () => {
  test("brings back every block type, keeps the state before it, and a second restore undoes the first", async () => {
    const page = await createPage();
    await writeBlocks(page, EVERY_BLOCK);
    const original = await outline(page);
    for (const type of EVERY_BLOCK.map((b) => b.type)) expect(original.some((line) => line.includes(`:${type}:`))).toBe(true);
    expect(original.some((line) => line.includes('"url":"https://example.com/docs"'))).toBe(true);
    const [v1] = await versions(page);

    // An agent rewrites the page: two versions (the state before, and its own).
    const conn = await createConn("write");
    const rewrite = await world.call("POST", `/pages/${page}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "replaced" }], replaceBlockIds: [] },
      headers: { "x-agent-connection-id": conn },
    });
    expect(rewrite.status).toBe(201);
    const blocks = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks as Array<{ id: string; depth: number }>;
    for (const block of blocks.filter((b) => b.depth === 0).slice(0, 5)) {
      await world.call("DELETE", `/pages/${page}/blocks/${encodeURIComponent(block.id)}`, { headers: { "x-agent-connection-id": conn } });
    }
    const changed = await outline(page);
    expect(changed).not.toEqual(original);

    broadcasts = 0;
    const restored = await world.call("POST", `/pages/${page}/versions/${v1!.id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.data.versionId).toMatch(/^ver_/);
    expect(await outline(page)).toEqual(original);
    // The open room hears about it.
    expect(broadcasts).toBe(1);

    const list = await versions(page);
    expect(list[0]).toMatchObject({ id: restored.body.data.versionId, reason: "restore", actor: OWNER.subjectId });
    // The state just before the restore is kept, so it can be restored.
    const before = list[1]!;
    const undo = await world.call("POST", `/pages/${page}/versions/${before.id}/restore`);
    expect(undo.status).toBe(200);
    expect(await outline(page)).toEqual(changed);
  });

  test("restoring what the page already holds changes nothing and writes no version", async () => {
    const page = await createPage();
    await writeBlocks(page, [{ type: "paragraph", content: "same" }]);
    const [v1] = await versions(page);
    const count = (await versions(page)).length;
    const res = await world.call("POST", `/pages/${page}/versions/${v1!.id}/restore`);
    expect(res.status).toBe(200);
    expect(res.body.data.versionId).toBeNull();
    expect((await versions(page)).length).toBe(count);
  });

  test("a viewer cannot restore; a read-only agent cannot; a confined agent only in its tree", async () => {
    const page = await createPage();
    await writeBlocks(page, [{ type: "paragraph", content: "x" }]);
    const [v1] = await versions(page);
    expect((await world.call("POST", `/pages/${page}/versions/${v1!.id}/restore`, { actor: VIEWER })).status).toBe(404);

    const reader = await createConn("read");
    expect(
      (await world.call("POST", `/pages/${page}/versions/${v1!.id}/restore`, { headers: { "x-agent-connection-id": reader } }))
        .status,
    ).toBe(404);

    const other = await createPage();
    const confined = await createConn("write", other);
    expect(
      (await world.call("POST", `/pages/${page}/versions/${v1!.id}/restore`, { headers: { "x-agent-connection-id": confined } }))
        .status,
    ).toBe(404);
    expect(
      (await world.call("GET", `/pages/${page}/versions`, { headers: { "x-agent-connection-id": confined } })).status,
    ).toBe(404);
  });

  test("a page in the trash cannot be restored to a version", async () => {
    const page = await createPage();
    await writeBlocks(page, [{ type: "paragraph", content: "x" }]);
    const [v1] = await versions(page);
    await world.call("DELETE", `/pages/${page}`);
    const res = await world.call("POST", `/pages/${page}/versions/${v1!.id}/restore`);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("page_in_trash");
  });

  test("an unknown version is 404", async () => {
    const page = await createPage();
    const res = await world.call("POST", `/pages/${page}/versions/ver_00000000000000000000000000000000/restore`, { org: ORG_A_PUBLIC });
    expect(res.status).toBe(404);
  });
});
