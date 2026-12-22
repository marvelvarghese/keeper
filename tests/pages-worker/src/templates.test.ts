// keeper-release KR-7: templates. Marking and unmarking (edit access), the
// list (readable only), and a use: the template, its sub-pages and a database
// (properties, views, rows with values, relation links) copied into new
// pages whose first update is their content, with the links, the inline
// database and the files inside the copy pointing at the copies.

import * as Y from "yjs";
import { createPagesRepository } from "@saas/db/pages";
import { BUILDER, OWNER, ORG_A, VIEWER, createWorld, executorFor, fromBase64, pageUuid, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createPage(title: string, parentId?: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}), ...extra } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function append(pageId: string, blocks: unknown[]): Promise<void> {
  const res = await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks } });
  expect(res.status).toBe(201);
}

async function content(pageId: string): Promise<Array<{ id: string; type: string; props: Record<string, unknown>; content: unknown }>> {
  const res = await world.call("GET", `/pages/${pageId}/content`);
  expect(res.status).toBe(200);
  return res.body.data.blocks;
}

async function children(parentId: string): Promise<Array<{ id: string; title: string; kind: string; icon: string | null; cover: string | null; databaseId: string | null }>> {
  const res = await world.call("GET", `/pages?parent=${parentId}`);
  expect(res.status).toBe(200);
  return res.body.data.pages;
}

async function upload(pageId: string, text: string): Promise<string> {
  const res = await world.call("POST", `/pages/${pageId}/files`, {
    rawBody: text,
    headers: { "content-type": "image/png", "content-length": String(text.length), "x-file-name": "pic.png" },
  });
  expect(res.status).toBe(201);
  return res.body.data.file.id as string;
}

function restrictToOwner(pageId: string) {
  const id = pageUuid(pageId);
  world.database.db
    .prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, '2026-12-22')`)
    .run(id, ORG_A, OWNER.subjectId);
  world.database.db
    .prepare(
      `INSERT INTO kp_page_grants (id, org_id, page_id, principal, role, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'full', ?, '2026-12-22', '2026-12-22')`,
    )
    .run(crypto.randomUUID(), ORG_A, id, OWNER.subjectId, OWNER.subjectId);
}

/** Every Yjs client that wrote a page's stored document. */
async function writers(pageId: string): Promise<number[]> {
  const res = await world.call("GET", `/pages/${pageId}/doc`);
  expect(res.status).toBe(200);
  return [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(fromBase64(res.body.data.state))).keys()];
}

function plain(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(plain).join("");
  if (content && typeof content === "object") {
    const record = content as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    if ("content" in record) return plain(record.content);
  }
  return "";
}

describe("marking a template", () => {
  test("an editor marks and unmarks; a viewer cannot; the list shows only what the caller can read", async () => {
    const page = await createPage("Weekly review", undefined, { icon: "📅" });
    expect((await world.call("PUT", `/pages/${page}/template`, { actor: VIEWER })).status).toBe(404);

    const marked = await world.call("PUT", `/pages/${page}/template`, { actor: BUILDER });
    expect(marked.status).toBe(200);
    expect(marked.body.data.template).toMatchObject({ id: page, title: "Weekly review", icon: "📅", kind: "page", markedBy: BUILDER.subjectId });
    // Twice is once.
    expect((await world.call("PUT", `/pages/${page}/template`)).status).toBe(200);
    expect(world.database.count("kp_page_templates")).toBe(1);

    const secret = await createPage("Secret plan");
    expect((await world.call("PUT", `/pages/${secret}/template`)).status).toBe(200);
    restrictToOwner(secret);

    const ids = async (actor = OWNER) => ((await world.call("GET", "/templates", { actor })).body.data.templates as Array<{ id: string }>).map((t) => t.id);
    expect((await ids()).sort()).toEqual([page, secret].sort());
    expect(await ids(BUILDER)).toEqual([page]);
    expect(await ids(VIEWER)).toEqual([page]);

    // A trashed template is not listed; a viewer cannot unmark.
    expect((await world.call("DELETE", `/pages/${page}/template`, { actor: VIEWER })).status).toBe(404);
    const unmarked = await world.call("DELETE", `/pages/${page}/template`, { actor: BUILDER });
    expect(unmarked.status).toBe(200);
    expect(unmarked.body.data).toEqual({ pageId: page, unmarked: true });
    expect(await ids(BUILDER)).toEqual([]);
    expect(world.database.count("events_event_log", "type = 'template.marked'")).toBe(2);
    expect(world.database.count("events_event_log", "type = 'template.unmarked'")).toBe(1);
  });

  test("an unmarked page cannot be used; a purged template leaves the list", async () => {
    const page = await createPage("Not a template");
    expect((await world.call("POST", `/templates/${page}/use`, { body: {} })).status).toBe(404);
    await world.call("PUT", `/pages/${page}/template`);
    expect((await world.call("DELETE", `/pages/${page}`)).status).toBe(200);
    expect((await world.call("GET", "/templates")).body.data.templates).toEqual([]);
    expect((await world.call("POST", `/templates/${page}/use`, { body: {} })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${page}?permanent=1`)).status).toBe(200);
    expect(world.database.count("kp_page_templates")).toBe(0);
  });
});

describe("using a template", () => {
  test("copies the page, two sub-pages and a database, links and files pointing at the copies", async () => {
    const outside = await createPage("Elsewhere");
    const template = await createPage("Project", undefined, { icon: "🚀" });
    await world.call("PATCH", `/pages/${template}`, { body: { cover: "preset:sky" } });
    const brief = await createPage("Brief", template, { icon: "📝" });
    const notes = await createPage("Notes", template);
    const picture = await upload(brief, "fake-png-bytes");
    await world.call("PATCH", `/pages/${brief}`, { body: { cover: picture } });

    // The database: a select, a number, a relation to itself, a view with a sort, a filter and a group.
    const db = (await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks", parentId: template, inline: true } })).body.data.page.id as string;
    const shape = (await world.call("GET", `/databases/${db}`)).body.data.database;
    const status = shape.properties[0];
    const done = status.config.options.find((o: { name: string }) => o.name === "Done");
    const points = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Points", type: "number" } })).body.data.property;
    const blocks = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Blocks", type: "relation", config: { targetDatabaseId: db } } })).body.data.property;
    const board = (
      await world.call("POST", `/databases/${db}/views`, {
        body: {
          name: "Board",
          type: "board",
          config: { groupBy: status.id, sorts: [{ property: points.id, direction: "desc" }], filter: { and: [{ property: points.id, op: "gt", value: 1 }] }, visible: ["title", points.id] },
        },
      })
    ).body.data.view;
    const r1 = (await world.call("POST", `/databases/${db}/rows`, { body: { title: "Write", values: { [status.id]: done.id, [points.id]: 3 } } })).body.data.page.id as string;
    const r2 = (await world.call("POST", `/databases/${db}/rows`, { body: { title: "Ship", values: { [points.id]: 5 } } })).body.data.page.id as string;
    expect((await world.call("PUT", `/pages/${r2}/relations/${blocks.id}`, { body: { targetRowIds: [r1] } })).status).toBe(200);

    await append(template, [
      { type: "heading", props: { level: 2 }, content: "Plan" },
      { type: "paragraph", content: [{ type: "text", text: "See ", styles: {} }, { type: "pageLink", props: { pageId: brief } }] },
      { type: "paragraph", content: [{ type: "text", text: "Also ", styles: {} }, { type: "pageLink", props: { pageId: outside } }] },
      { type: "database", props: { databaseId: db, viewId: board.id } },
    ]);
    await append(brief, [
      { type: "paragraph", content: "The brief" },
      { type: "image", props: { url: `keeper://file/${picture}`, name: "pic.png" } },
      { type: "paragraph", content: [{ type: "pageLink", props: { pageId: notes } }] },
    ]);
    expect((await world.call("PUT", `/pages/${template}/template`)).status).toBe(200);
    const target = await createPage("Projects");

    const used = await world.call("POST", `/templates/${template}/use`, { body: { parentId: target, title: "Launch" }, actor: BUILDER });
    expect(used.status).toBe(201);
    const copy = used.body.data.page;
    expect(copy).toMatchObject({ title: "Launch", icon: "🚀", cover: "preset:sky", parentId: target, kind: "page" });
    expect(copy.createdBy).toBe(BUILDER.subjectId);
    expect(used.body.data.copied).toBe(6); // the page, two sub-pages, the database, two rows
    expect(copy.id).not.toBe(template);

    const subs = await children(copy.id);
    expect(subs.map((p) => p.title)).toEqual(["Brief", "Notes", "Tasks"]);
    const [briefCopy, notesCopy, dbCopy] = subs as [typeof subs[0], typeof subs[0], typeof subs[0]];
    expect(briefCopy.icon).toBe("📝");
    expect(dbCopy.kind).toBe("database");
    expect([briefCopy.id, notesCopy.id, dbCopy.id]).not.toContain(brief);

    // Every copy's first update makes its root: no seed under the content.
    for (const id of [copy.id, briefCopy.id, notesCopy.id]) expect(await writers(id)).not.toContain(0);
    expect(await writers(template)).toContain(0);
    const original = await content(template);
    const copied = await content(copy.id);
    expect(copied.map((b) => [b.type, plain(b.content)])).toEqual(original.map((b) => [b.type, plain(b.content)]));
    expect(copied.map((b) => b.id)).not.toContain(original[1]!.id);

    // Links inside the copy point at the copies; the link outside stays.
    const link = (block: { content: unknown }) => (block.content as Array<{ type: string; props?: { pageId: string } }>).find((c) => c.type === "pageLink")!.props!.pageId;
    const plan = copied.find((b) => plain(b.content) === "See ")!;
    expect(link(plan)).toBe(briefCopy.id);
    expect(link(copied.find((b) => plain(b.content) === "Also ")!)).toBe(outside);
    const inline = copied.find((b) => b.type === "database")!;
    expect(inline.props.databaseId).toBe(dbCopy.id);

    // The brief: its link to Notes, its image and its cover are the copies'.
    const briefBlocks = await content(briefCopy.id);
    expect(link(briefBlocks.find((b) => b.type === "paragraph" && Array.isArray(b.content) && (b.content as unknown[]).length === 1 && plain(b.content) === "")!)).toBe(notesCopy.id);
    const image = briefBlocks.find((b) => b.type === "image")!;
    const fileCopy = String(image.props.url).slice("keeper://file/".length);
    expect(fileCopy).not.toBe(picture);
    expect(briefCopy.cover).toBe(fileCopy);
    const file = await world.call("GET", `/files/${fileCopy}`);
    expect(file.status).toBe(200);
    expect(file.body.data.file.pageId).toBe(briefCopy.id);
    expect(world.files.objects.size).toBe(2);
    expect(world.database.count("kp_files")).toBe(2);

    // The database: its properties, views and rows, with their values and links.
    const dbShape = (await world.call("GET", `/databases/${dbCopy.id}`)).body.data.database;
    expect(dbShape.inline).toBe(true);
    expect(dbShape.properties.map((p: { name: string }) => p.name)).toEqual(["Status", "Points", "Blocks"]);
    const [statusCopy, pointsCopy, blocksCopy] = dbShape.properties;
    expect(statusCopy.id).not.toBe(status.id);
    expect(statusCopy.config.options.map((o: { id: string }) => o.id)).toEqual(status.config.options.map((o: { id: string }) => o.id));
    expect(blocksCopy.config.targetDatabaseId).toBe(dbCopy.id);
    const boardCopy = dbShape.views.find((v: { name: string }) => v.name === "Board");
    expect(inline.props.viewId).toBe(boardCopy.id);
    expect(boardCopy.config).toEqual({
      groupBy: statusCopy.id,
      sorts: [{ property: pointsCopy.id, direction: "desc" }],
      filter: { and: [{ property: pointsCopy.id, op: "gt", value: 1 }] },
      visible: ["title", pointsCopy.id],
    });
    const rows = (await world.call("POST", `/databases/${dbCopy.id}/query`, { body: {} })).body.data.rows as Array<{ id: string; title: string; values: Record<string, unknown> }>;
    expect(rows.map((r) => r.title)).toEqual(["Write", "Ship"]);
    expect(rows.map((r) => r.id)).not.toContain(r1);
    expect(rows[0]!.values[statusCopy.id]).toBe(done.id);
    expect(rows[0]!.values[pointsCopy.id]).toBe(3);
    expect(rows[1]!.values[pointsCopy.id]).toBe(5);
    const linked = await world.call("GET", `/pages/${rows[1]!.id}/relations/${blocksCopy.id}`);
    expect(linked.body.data.rows.map((r: { id: string }) => r.id)).toEqual([rows[0]!.id]);

    // The template is untouched, and the event says what happened.
    expect((await children(template)).map((p) => p.id)).toEqual([brief, notes, db]);
    expect(world.database.count("events_event_log", "type = 'template.used'")).toBe(1);

    // Purging the template breaks nothing in the copy.
    await world.call("DELETE", `/pages/${template}`);
    expect((await world.call("DELETE", `/pages/${template}?permanent=1`)).status).toBe(200);
    expect((await world.call("GET", `/files/${fileCopy}`)).status).toBe(200);
    expect([...world.files.objects.keys()]).toHaveLength(1);
  });

  test("a sub-page the caller cannot read is not copied; a copy with no content is seeded", async () => {
    const template = await createPage("Team");
    const open = await createPage("Open", template);
    // A page with no document yet (made before its seed, say).
    world.database.db.prepare(`DELETE FROM kp_page_docs WHERE page_id = ?`).run(pageUuid(open));
    world.database.db.prepare(`DELETE FROM kp_blocks WHERE page_id = ?`).run(pageUuid(open));
    const hidden = await createPage("Hidden", template);
    await createPage("Under hidden", hidden);
    restrictToOwner(hidden);
    await world.call("PUT", `/pages/${template}/template`);

    const used = await world.call("POST", `/templates/${template}/use`, { body: {}, actor: BUILDER });
    expect(used.status).toBe(201);
    expect(used.body.data.copied).toBe(2);
    expect(used.body.data.page.parentId).toBeNull();
    const subs = await children(used.body.data.page.id);
    expect(subs.map((p) => p.title)).toEqual(["Open"]);
    // Seeded: the deterministic seed, client 0.
    expect(await writers(subs[0]!.id)).toEqual([0]);

    // The owner, who can read it, gets all four.
    expect((await world.call("POST", `/templates/${template}/use`, { body: {} })).body.data.copied).toBe(4);
  });

  test("who may use: read on the template, edit where the copy goes", async () => {
    const template = await createPage("Doc");
    await world.call("PUT", `/pages/${template}/template`);
    const parent = await createPage("Parent");
    // A viewer can read the template but not add pages.
    expect((await world.call("POST", `/templates/${template}/use`, { body: { parentId: parent }, actor: VIEWER })).status).toBe(404);
    expect((await world.call("POST", `/templates/${template}/use`, { body: {}, actor: VIEWER })).status).toBe(404);
    restrictToOwner(template);
    expect((await world.call("POST", `/templates/${template}/use`, { body: {}, actor: BUILDER })).status).toBe(404);
    expect((await world.call("POST", `/templates/${template}/use`, { body: { parentId: "nope" } })).status).toBe(422);
  });

  test("an agent confined to a root uses templates inside it, into pages inside it", async () => {
    const root = await createPage("Agent root");
    const inside = await createPage("Inside template", root);
    const outsideTemplate = await createPage("Outside template");
    await world.call("PUT", `/pages/${inside}/template`);
    await world.call("PUT", `/pages/${outsideTemplate}/template`);
    const made = await world.call("POST", "/agent-connections", { body: { name: "Bot", access: "write", rootPageId: root } });
    expect(made.status).toBe(201);
    const headers = { "x-agent-connection-id": made.body.data.connection.id as string };

    const listed = await world.call("GET", "/templates", { headers });
    expect(listed.body.data.templates.map((t: { id: string }) => t.id)).toEqual([inside]);
    expect((await world.call("POST", `/templates/${outsideTemplate}/use`, { body: { parentId: root }, headers })).status).toBe(404);
    expect((await world.call("POST", `/templates/${inside}/use`, { body: {}, headers })).status).toBe(404);
    const used = await world.call("POST", `/templates/${inside}/use`, { body: { parentId: root }, headers });
    expect(used.status).toBe(201);
    expect(used.body.data.page.createdBy).toBe(made.body.data.connection.id);
    // An agent cannot mark outside its root either.
    expect((await world.call("PUT", `/pages/${outsideTemplate}/template`, { headers })).status).toBe(404);
  });

  test("more than 200 pages answers 413 and makes nothing", async () => {
    const template = await createPage("Big");
    await world.call("PUT", `/pages/${template}/template`);
    const repo = createPagesRepository(executorFor(world.database));
    for (let i = 0; i < 200; i++) {
      const made = await repo.createPage({
        id: crypto.randomUUID() as never,
        orgId: ORG_A,
        parentId: pageUuid(template),
        kind: "page",
        title: `Child ${i}`,
        icon: null,
        position: `a${String(i).padStart(4, "0")}`,
        actor: OWNER.subjectId,
        createdAt: new Date(),
      });
      expect(made.ok).toBe(true);
    }
    const before = world.database.count("kp_pages");
    const res = await world.call("POST", `/templates/${template}/use`, { body: {} });
    expect(res.status).toBe(413);
    expect(res.body.error).toMatchObject({ code: "template_too_large", details: { max: 200 } });
    expect(world.database.count("kp_pages")).toBe(before);
  });
});

describe("template review (KR-7)", () => {
  it("does not let an agent confined to a root copy in a file from outside it", async () => {
    const outside = await createPage("Outside");
    const secret = await upload(outside, "png secret");
    const root = await createPage("Agent root");
    const tpl = await createPage("Template", root);
    await append(tpl, [{ type: "image", props: { url: `keeper://file/${secret}`, name: "pic.png" } }]);
    const conn = (await world.call("POST", "/agent-connections", { body: { name: "Bot", access: "write", rootPageId: root } })).body.data.connection.id as string;
    const headers = { "x-agent-connection-id": conn };
    expect((await world.call("PUT", `/pages/${tpl}/template`, { headers })).status).toBeLessThan(300);
    const used = await world.call("POST", `/templates/${tpl}/use`, { headers, body: { parentId: root } });
    expect(used.status).toBe(201);
    // The copy still names the outside file; no copy of it was made for the agent's tree.
    expect(world.database.count("kp_files")).toBe(1);
    const copy = used.body.data.page.id as string;
    expect(JSON.stringify(await content(copy))).toContain(secret);
  });

  it("refuses a template that would copy more than 100 files, and keeps nothing", async () => {
    const tpl = await createPage("Gallery");
    const blocks = [];
    for (let i = 0; i < 101; i++) blocks.push({ type: "image", props: { url: `keeper://file/${await upload(tpl, `png ${i}`)}`, name: "pic.png" } });
    await append(tpl, blocks);
    expect((await world.call("PUT", `/pages/${tpl}/template`)).status).toBeLessThan(300);
    const pagesBefore = world.database.count("kp_pages", "trashed_at IS NULL");
    const filesBefore = world.database.count("kp_files");
    const used = await world.call("POST", `/templates/${tpl}/use`, { body: {} });
    expect(used.status).toBe(413);
    expect(used.body.error?.code).toBe("template_too_large");
    expect(world.database.count("kp_pages", "trashed_at IS NULL")).toBe(pagesBefore);
    expect(world.database.count("kp_files")).toBe(filesBefore);
  });
});
