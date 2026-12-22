// KR-6: export. A page as Markdown or HTML, a subtree as a zip, only what the
// caller can read — and the round trip: a subtree exported to Markdown and
// imported again has the same blocks, for every KP1 block type.

import * as Y from "yjs";
import { unzipSync, strFromU8 } from "fflate";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { getEditor } from "@pages-worker/doc/editor";
import { runImportStep } from "@pages-worker/imports/runner";
import { route } from "@pages-worker/router";
import { BUILDER, createWorld, fromBase64, ORG_A, ORG_A_PUBLIC, OUTSIDER, OWNER, pageUuid, toBase64, VIEWER, type Actor, type World } from "./harness.js";

const PNG = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
);

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createPage(title: string, parentId?: string, kind?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}), ...(kind ? { kind } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function upload(pageId: string, name: string, mime: string, bytes: Uint8Array): Promise<string> {
  const res = await route(
    new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/files`, {
      method: "POST",
      headers: {
        "x-actor-subject-id": OWNER.subjectId,
        "x-actor-subject-type": "user",
        "content-type": mime,
        "content-length": String(bytes.byteLength),
        "x-file-name": encodeURIComponent(name),
      },
      body: bytes,
    }),
    world.env,
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { data: { file: { id: string } } }).data.file.id;
}

async function write(pageId: string, blocks: unknown[]): Promise<void> {
  const initial = await world.call("GET", `/pages/${pageId}/doc`);
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, fromBase64(initial.body.data.state as string));
  const editor = await getEditor();
  editor.blocksToYXmlFragment(blocks as never, ydoc.getXmlFragment(PAGE_DOC_FRAGMENT));
  const res = await world.call("POST", `/pages/${pageId}/doc`, { body: { update: toBase64(Y.encodeStateAsUpdate(ydoc)) } });
  expect(res.status).toBe(200);
}

async function exportRaw(pageId: string, query: string, actor: Actor = OWNER): Promise<Response> {
  return route(
    new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/export${query}`, {
      headers: { "x-actor-subject-id": actor.subjectId, "x-actor-subject-type": actor.subjectType },
    }),
    world.env,
  );
}

async function contentOf(pageId: string): Promise<Array<Record<string, unknown>>> {
  return (await world.call("GET", `/pages/${pageId}/content`)).body.data.blocks;
}

async function children(id: string): Promise<Array<{ id: string; title: string; kind: string }>> {
  return (await world.call("GET", `/pages?parent=${id}`)).body.data.pages;
}

/** A page with every KP1 block type, a child it links to, and three files. */
async function guide(): Promise<{ guide: string; child: string }> {
  const guideId = await createPage("Guide");
  const child = await createPage("Child page", guideId);
  await write(child, [{ type: "paragraph", content: ["I am the child."] }]);
  const png = await upload(guideId, "diagram.png", "image/png", PNG);
  const pdf = await upload(guideId, "notes.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.4 tiny"));
  const mp4 = await upload(guideId, "clip.mp4", "video/mp4", new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]));
  await write(guideId, [
    { type: "heading", props: { level: 1 }, content: ["One"] },
    { type: "heading", props: { level: 2 }, content: ["Two"] },
    { type: "heading", props: { level: 3 }, content: ["Three"] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "bold", styles: { bold: true } },
        " ",
        { type: "text", text: "italic", styles: { italic: true } },
        " ",
        { type: "text", text: "code", styles: { code: true } },
        " ",
        { type: "text", text: "gone", styles: { strike: true } },
        " ",
        { type: "link", href: "https://example.com/", content: "a link" },
        " and ",
        { type: "pageLink", props: { pageId: child } },
      ],
    },
    { type: "bulletListItem", content: ["bullet"], children: [{ type: "bulletListItem", content: ["nested"] }] },
    { type: "numberedListItem", content: ["first"] },
    { type: "checkListItem", props: { checked: true }, content: ["done"] },
    { type: "toggleListItem", content: ["toggle"], children: [{ type: "paragraph", content: ["inside"] }] },
    { type: "quote", content: ["quoted"] },
    { type: "codeBlock", props: { language: "python" }, content: ["print('hi')"] },
    {
      type: "table",
      content: {
        type: "tableContent",
        headerRows: 1,
        rows: [{ cells: [["a"], ["b"]] }, { cells: [["1"], ["2"]] }],
      },
    },
    { type: "image", props: { url: `keeper://file/${png}`, name: "diagram.png" } },
    { type: "file", props: { url: `keeper://file/${pdf}`, name: "notes.pdf" } },
    { type: "video", props: { url: `keeper://file/${mp4}`, name: "clip.mp4" } },
    { type: "callout", props: { emoji: "🚀" }, content: ["Launch"] },
    { type: "bookmark", props: { url: "https://example.com/docs" } },
    { type: "paragraph", content: ["<script>alert(1)</script>"] },
  ]);
  return { guide: guideId, child };
}

/** Blocks without ids, file ids as file names, page ids as titles. */
async function normalize(blocks: Array<Record<string, unknown>>): Promise<unknown> {
  const files = new Map<string, string>();
  for (const row of world.database.db.prepare("SELECT id, name FROM kp_files").all() as Array<{ id: string; name: string }>) {
    files.set(`file_${row.id.replace(/-/g, "")}`, row.name);
  }
  const titles = new Map<string, string>();
  for (const row of world.database.db.prepare("SELECT id, title FROM kp_pages").all() as Array<{ id: string; title: string }>) {
    titles.set(`pg_${row.id.replace(/-/g, "")}`, row.title);
  }
  return JSON.parse(
    JSON.stringify(blocks, (key, value) => {
      if (key === "id") return undefined;
      if (key === "url" && typeof value === "string" && value.startsWith("keeper://file/")) return `FILE:${files.get(value.slice(14))}`;
      if (key === "pageId" && typeof value === "string") return `PAGE:${titles.get(value)}`;
      return value;
    }),
  );
}

describe("GET …/pages/{id}/export", () => {
  it("answers one page as Markdown with its title as front matter, and as a standalone HTML document", async () => {
    const { guide: id } = await guide();
    const md = await exportRaw(id, "?format=markdown");
    expect(md.status).toBe(200);
    expect(md.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(md.headers.get("content-disposition")).toContain('filename="Guide.md"');
    const text = await md.text();
    expect(text.startsWith('---\ntitle: "Guide"\n---\n')).toBe(true);
    expect(text).toContain("# One");
    expect(text).toContain("**bold**");
    expect(text).not.toContain("<!-- id:");

    const html = await exportRaw(id, "?format=html");
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("content-security-policy")).toBe("sandbox");
    const page = await html.text();
    expect(page).toContain("<h1>Guide</h1>");
    expect(page).toContain("<h2>One</h2>");
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).not.toContain("<script>alert");
    expect(page).toContain('<a href="https://example.com/" rel="noopener noreferrer">a link</a>');
    expect(world.database.count("events_event_log", "type = 'page.exported'")).toBe(2);
  });

  it("exports a subtree as a zip laid out the way Notion lays one out, with the files", async () => {
    const { guide: id } = await guide();
    const res = await exportRaw(id, "?format=markdown&subtree=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(["Guide.md", "Guide/Child page.md", "Guide/clip.mp4", "Guide/diagram.png", "Guide/notes.pdf"]);
    const md = strFromU8(files["Guide.md"]!);
    expect(md).toContain("[Child page](Guide/Child%20page.md)");
    expect(md).toContain("![diagram.png](Guide/diagram.png)");
    expect(files["Guide/diagram.png"]).toEqual(PNG);
  });

  it("round-trips: a subtree exported to Markdown and imported again has the same blocks, for every KP1 block type", async () => {
    const { guide: id, child } = await guide();
    const zip = new Uint8Array(await (await exportRaw(id, "?format=markdown&subtree=1")).arrayBuffer());
    const started = await route(
      new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/imports?source=markdown`, {
        method: "POST",
        headers: {
          "x-actor-subject-id": OWNER.subjectId,
          "x-actor-subject-type": "user",
          "content-length": String(zip.byteLength),
          "x-file-name": "Guide.zip",
        },
        body: zip,
      }),
      world.env,
    );
    expect(started.status).toBe(202);
    const jobId = ((await started.json()) as { data: { importJob: { id: string } } }).data.importJob.id;
    for (let i = 0; i < 100; i++) if ((await runImportStep(world.env, pageUuid(jobId) as Uuid)) === "finished") break;
    const job = (await world.call("GET", `/imports/${jobId}`)).body.data.importJob;
    expect(job.state).toBe("done");
    expect(job.errors).toEqual([]);

    const [copy] = (await children(job.rootPageId)).filter((p) => p.title === "Guide");
    expect(copy).toBeDefined();
    const [childCopy] = await children(copy!.id);
    expect(childCopy!.title).toBe("Child page");
    expect(await normalize(await contentOf(copy!.id))).toEqual(await normalize(await contentOf(id)));
    expect(await normalize(await contentOf(childCopy!.id))).toEqual(await normalize(await contentOf(child)));
  });

  it("exports a database as CSV with its rows as pages, guarding cells a spreadsheet would run", async () => {
    const parent = await createPage("Plans");
    const db = await createPage("Tasks", parent, "database");
    const props = (await world.call("GET", `/databases/${db}`)).body.data.database.properties as Array<{ id: string; name: string; config: { options: Array<{ id: string; name: string }> } }>;
    const status = props.find((p) => p.name === "Status")!;
    await world.call("POST", `/databases/${db}/rows`, { body: { title: "=HYPERLINK(\"http://x\")", values: { [status.id]: status.config.options[2]!.id } } });
    await world.call("POST", `/databases/${db}/rows`, { body: { title: "Write, edit", values: {} } });
    const files = unzipSync(new Uint8Array(await (await exportRaw(parent, "?format=markdown&subtree=1")).arrayBuffer()));
    const names = Object.keys(files).sort();
    expect(names.filter((n) => !n.startsWith("Plans/Tasks/"))).toEqual(["Plans.md", "Plans/Tasks.csv"]);
    expect(names.filter((n) => n.startsWith("Plans/Tasks/"))).toHaveLength(2);
    expect(names).toContain("Plans/Tasks/Write, edit.md");
    expect(strFromU8(files["Plans/Tasks.csv"]!)).toBe('Name,Status\n"\'=HYPERLINK(""http://x"")",Done\n"Write, edit",\n');
  });

  it("leaves out what the caller cannot read, with everything under it, and refuses those who cannot read the page", async () => {
    const { guide: id, child } = await guide();
    world.database.db
      .prepare("INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, ?)")
      .run(pageUuid(child), ORG_A, OWNER.subjectId, new Date().toISOString());
    const files = unzipSync(new Uint8Array(await (await exportRaw(id, "?format=markdown&subtree=1", BUILDER)).arrayBuffer()));
    expect(Object.keys(files)).not.toContain("Guide/Child page.md");
    // Its title is not leaked through the link either.
    expect(strFromU8(files["Guide.md"]!)).not.toContain("Child page");
    expect((await exportRaw(id, "?format=markdown", VIEWER)).status).toBe(200);
    expect((await exportRaw(id, "?format=markdown", OUTSIDER)).status).toBe(404);
    expect((await exportRaw(id, "?format=pdf")).status).toBe(422);
  });

  it("refuses a subtree of more than 500 pages with 413", async () => {
    const root = await createPage("Big");
    const now = new Date().toISOString();
    const insert = world.database.db.prepare(
      "INSERT INTO kp_pages (id, org_id, parent_id, kind, title, position, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 'page', ?, ?, ?, ?, ?, ?)",
    );
    for (let i = 0; i < 501; i++) {
      insert.run(crypto.randomUUID(), ORG_A, pageUuid(root), `P${i}`, `a${String(i).padStart(4, "0")}`, OWNER.subjectId, OWNER.subjectId, now, now);
    }
    const res = await exportRaw(root, "?format=markdown&subtree=1");
    expect(res.status).toBe(413);
  });
});

describe("export review (KR-6)", () => {
  it("never lets a file take a page's path in the zip", async () => {
    const parent = await createPage("P");
    await createPage("Notes", parent);
    await upload(parent, "Notes.md", "text/plain", new TextEncoder().encode("attacker"));
    const files = unzipSync(new Uint8Array(await (await exportRaw(parent, "?format=markdown&subtree=1")).arrayBuffer()));
    expect(strFromU8(files["P/Notes.md"]!)).toContain('title: "Notes"');
    expect(Object.keys(files).filter((n) => n.startsWith("P/Notes")).sort()).toEqual(["P/Notes (2).md", "P/Notes.md"]);
  });

  it("writes negative numbers as numbers, and guards formulas", async () => {
    const { databaseCsv } = await import("@pages-worker/export/build");
    const csv = databaseCsv(
      [
        { id: "n", name: "N", type: "number", config: {} },
        { id: "t", name: "T", type: "text", config: {} },
      ],
      [{ title: "-x", values: new Map<string, string | number>([["n", -5], ["t", "@SUM(1)"]]) as never }],
    );
    expect(csv).toBe("Name,N,T\n'-x,-5,'@SUM(1)\n");
  });
});
