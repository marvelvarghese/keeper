import { BLOCKS_SCHEMA_VERSION } from "@saas/blocks/schema";
import { OWNER, Tab, createWorld, toBase64, type World } from "./harness";

// KB-1: a page's document carries the highest editor schema version that
// wrote it, and an app older than that cannot save to it (409
// schema_too_new): it would delete the blocks it does not know. Reading is
// always allowed.

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createPage(): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title: "Versioned" } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function open(page: string): Promise<{ tab: Tab; seq: number; schemaVersion: number }> {
  const res = await world.call("GET", `/pages/${page}/doc`);
  expect(res.status).toBe(200);
  const tab = new Tab();
  tab.receive(res.body.data.state);
  return { tab, seq: res.body.data.seq as number, schemaVersion: res.body.data.schemaVersion as number };
}

/** POST the tab's pending edits, naming `schemaVersion` unless it is undefined. */
function save(tab: Tab, page: string, schemaVersion?: unknown) {
  const body: Record<string, unknown> = {
    update: toBase64(tab.takeUpdate()),
    stateVector: toBase64(tab.stateVector()),
  };
  if (schemaVersion !== undefined) body.schemaVersion = schemaVersion;
  return world.call("POST", `/pages/${page}/doc`, { actor: OWNER, body });
}

describe("the document's schema version (KB-1)", () => {
  it("a new page is version 1 (its content needs no more), and a save from the current app raises it to the app's", async () => {
    // 2 since KC-8 (the mention inline type), 3 since KD-10 (the database
    // block), 4 since KB-2 (columns and the table of contents), 5 since KB-3
    // (equations), 6 since KB-4 (synced blocks), 7 since KB-5 (embeds), 8
    // since KB-6 (buttons), 9 since KB-7 (date mentions), 10 since KQ-2
    // (pieces).
    expect(BLOCKS_SCHEMA_VERSION).toBe(10);
    const page = await createPage();
    const { tab, schemaVersion } = await open(page);
    expect(schemaVersion).toBe(1);

    tab.type(0, "hello");
    expect((await save(tab, page, BLOCKS_SCHEMA_VERSION)).status).toBe(200);
    expect((await open(page)).schemaVersion).toBe(BLOCKS_SCHEMA_VERSION);
  });

  it("KC-8: a server write records only what its content needs: 1, or 2 once a block mentions someone", async () => {
    const page = await createPage();
    const plain = await world.call("POST", `/pages/${page}/blocks`, {
      actor: OWNER,
      body: { blocks: [{ type: "paragraph", content: "plain" }] },
    });
    expect(plain.status).toBe(201);
    expect((await open(page)).schemaVersion).toBe(1);
    const { tab } = await open(page);
    await tab.append({ type: "paragraph", content: [{ type: "mention", props: { userId: "usr_22222222222222222222222222222222" } }] } as never);
    expect((await save(tab, page, 1)).status).toBe(200);
    // A version-1 app could not have made it, but whoever did: the page now needs 2.
    expect((await open(page)).schemaVersion).toBe(2);
    const { tab: old } = await open(page);
    old.type(0, "x");
    expect((await save(old, page, 1)).status).toBe(409);
  });

  it("KD-10: a page holding an inline database needs 3; it projects as a database block, and an append beside it leaves it", async () => {
    const page = await createPage();
    const databaseId = "pg_33333333333333333333333333333333";
    const viewId = "view_44444444444444444444444444444444";
    const added = await world.call("POST", `/pages/${page}/blocks`, {
      actor: OWNER,
      body: { blocks: [{ type: "database", props: { databaseId, viewId } }] },
    });
    expect(added.status).toBe(201);
    expect((await open(page)).schemaVersion).toBe(3);
    const appended = await world.call("POST", `/pages/${page}/blocks`, {
      actor: OWNER,
      body: { blocks: [{ type: "paragraph", content: "after" }] },
    });
    expect(appended.status).toBe(201);
    const blocks = await world.call("GET", `/pages/${page}/blocks`);
    expect(blocks.status).toBe(200);
    const rows = blocks.body.data.blocks as Array<{ type: string; props: Record<string, unknown> }>;
    expect(rows.filter((b) => b.type === "database")).toEqual([expect.objectContaining({ props: expect.objectContaining({ databaseId, viewId }) })]);
    expect(rows.some((b) => b.type === "paragraph")).toBe(true);
    // A version-2 app would delete the block: it may not save.
    const { tab } = await open(page);
    tab.type(0, "x");
    expect((await save(tab, page, 2)).status).toBe(409);
  });

  it("KB-2: a page with columns or a table of contents needs 4; a version-3 app may not save it", async () => {
    const page = await createPage();
    const added = await world.call("POST", `/pages/${page}/blocks`, {
      actor: OWNER,
      body: {
        blocks: [
          {
            type: "columnList",
            children: [
              { type: "column", children: [{ type: "paragraph", content: "Left" }] },
              { type: "column", children: [{ type: "paragraph", content: "Right" }] },
            ],
          },
        ],
      },
    });
    expect(added.status).toBe(201);
    expect((await open(page)).schemaVersion).toBe(4);
    const blocks = await world.call("GET", `/pages/${page}/blocks`);
    const rows = blocks.body.data.blocks as Array<{ type: string; text: string; depth: number }>;
    expect(rows.filter((r) => r.type !== "paragraph" || r.text !== "").map((r) => [r.type, r.depth, r.text])).toEqual([
      ["columnList", 0, ""],
      ["column", 1, ""],
      ["paragraph", 2, "Left"],
      ["column", 1, ""],
      ["paragraph", 2, "Right"],
    ]);
    const { tab } = await open(page);
    tab.type(0, "x");
    expect((await save(tab, page, 3)).status).toBe(409);

    const toc = await createPage();
    expect((await world.call("POST", `/pages/${toc}/blocks`, { actor: OWNER, body: { blocks: [{ type: "tableOfContents" }] } })).status).toBe(201);
    expect((await open(toc)).schemaVersion).toBe(4);
  });

  it("KB-5: a page with an embed needs 7, and its row's text is its title and link", async () => {
    const page = await createPage();
    const url = "https://youtu.be/dQw4w9WgXcQ";
    const added = await world.call("POST", `/pages/${page}/blocks`, {
      actor: OWNER,
      body: { blocks: [{ type: "embed", props: { url, provider: "youtube", embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", title: "A talk" } }] },
    });
    expect(added.status).toBe(201);
    expect((await open(page)).schemaVersion).toBe(7);
    const rows = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks as Array<{ type: string; text: string }>;
    expect(rows.find((r) => r.type === "embed")?.text).toBe(`A talk ${url}`);
  });

  it("KB-3: a page with a block or inline equation needs 5", async () => {
    const page = await createPage();
    const added = await world.call("POST", `/pages/${page}/blocks`, {
      actor: OWNER,
      body: { blocks: [{ type: "equation", props: { latex: "a^2+b^2=c^2" } }] },
    });
    expect(added.status).toBe(201);
    expect((await open(page)).schemaVersion).toBe(5);
    const blocks = await world.call("GET", `/pages/${page}/blocks`);
    const rows = blocks.body.data.blocks as Array<{ type: string; text: string }>;
    expect(rows.filter((r) => r.type === "equation").map((r) => r.text)).toEqual(["a^2+b^2=c^2"]);
    const { tab } = await open(page);
    tab.type(0, "x");
    expect((await save(tab, page, 4)).status).toBe(409);

    const inline = await createPage();
    const added2 = await world.call("POST", `/pages/${inline}/blocks`, {
      actor: OWNER,
      body: { blocks: [{ type: "paragraph", content: [{ type: "inlineEquation", props: { latex: "x" } }] }] },
    });
    expect(added2.status).toBe(201);
    expect((await open(inline)).schemaVersion).toBe(5);
  });

  it("rises to the writer's version and never goes down", async () => {
    const page = await createPage();
    const { tab } = await open(page);

    tab.type(0, "a");
    expect((await save(tab, page, 3)).status).toBe(200);
    expect((await open(page)).schemaVersion).toBe(3);

    // A server-built write (an agent's append) stamps what its content needs,
    // 1 here, which does not lower the page's.
    const appended = await world.call("POST", `/pages/${page}/blocks`, {
      actor: OWNER,
      body: { blocks: [{ type: "paragraph", content: "from an agent" }] },
    });
    expect(appended.status).toBe(201);
    expect((await open(page)).schemaVersion).toBe(3);
  });

  it("refuses, without merging, a save from an app older than the page", async () => {
    const page = await createPage();
    const newer = await open(page);
    newer.tab.type(0, "new");
    expect((await save(newer.tab, page, 2)).status).toBe(200);

    const before = await open(page);
    const old = await open(page);
    old.tab.type(0, " old edit");

    const res = await save(old.tab, page, 1);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("schema_too_new");
    expect(res.body.error?.details).toEqual({ schemaVersion: 2, clientSchemaVersion: 1 });

    const after = await open(page);
    expect(after.seq).toBe(before.seq);
    expect(after.schemaVersion).toBe(2);
    const blocks = await world.call("GET", `/pages/${page}/blocks`);
    expect(blocks.body.data.blocks.map((b: { text: string }) => b.text)).toEqual(["new"]);
  });

  it("takes a save with no version (an app from before KB-1) as version 1", async () => {
    const page = await createPage();
    const { tab } = await open(page);
    tab.type(0, "x");
    // On a version-1 page an old app still saves.
    expect((await save(tab, page)).status).toBe(200);

    tab.type(0, "y");
    expect((await save(tab, page, 2)).status).toBe(200);

    tab.type(0, "z");
    const res = await save(tab, page);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("schema_too_new");
    expect(res.body.error?.details).toEqual({ schemaVersion: 2, clientSchemaVersion: 1 });
  });

  it("refuses a pull through the save route too, so an idle old tab learns to stop", async () => {
    const page = await createPage();
    const { tab } = await open(page);
    tab.type(0, "v2");
    expect((await save(tab, page, 2)).status).toBe(200);

    const idle = await open(page);
    // Nothing pending: an empty update, as DocSync's pull sends.
    const res = await save(idle.tab, page, 1);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("schema_too_new");
  });

  it("reading stays allowed whatever the version", async () => {
    const page = await createPage();
    const { tab } = await open(page);
    tab.type(0, "read me");
    expect((await save(tab, page, 5)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/doc`)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/blocks`)).status).toBe(200);
    expect((await world.call("GET", `/pages/${page}/content`)).status).toBe(200);
  });

  it.each([["two"], [0], [-1], [1.5]])("rejects schemaVersion %p", async (bad) => {
    const page = await createPage();
    const { tab } = await open(page);
    tab.type(0, "x");
    const res = await save(tab, page, bad);
    expect(res.status).toBe(422);
    expect(res.body.error?.details).toEqual({ fields: { schemaVersion: ["Must be a positive integer"] } });
  });
});
