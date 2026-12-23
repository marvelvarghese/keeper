// KY-1: pictures of a recording are files of its page: deleted for
// meetings-worker alone, gone with the page, and kept from whoever may not
// read what was recorded.

import { unzipSync } from "fflate";
import { route } from "@pages-worker/router";
import { BUILDER, createWorld, ORG_A, ORG_A_PUBLIC, ORG_B_PUBLIC, OWNER, pageUuid, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const uuid = (publicId: string) => publicId.slice(publicId.indexOf("_") + 1).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const run = (sql: string, ...values: unknown[]) => world.database.db.prepare(sql).run(...(values as never[]));

async function request(method: string, path: string, init: { actor?: Actor; headers?: Record<string, string>; body?: string | Uint8Array; host?: string } = {}) {
  const actor = init.actor ?? OWNER;
  return route(
    new Request(`https://${init.host ?? "pages.internal"}${path}`, {
      method,
      headers: { "x-actor-subject-id": actor.subjectId, "x-actor-subject-type": "user", ...(init.headers ?? {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
    }),
    world.env,
  );
}

/** A page OWNER made with a meeting BUILDER recorded, and one picture of it. */
async function pictured() {
  const pageId = (await world.call("POST", "/pages", { body: { title: "Demo" } })).body.data.page.id as string;
  const bytes = new Uint8Array([1, 2, 3]);
  const uploaded = await request("POST", `/v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/files`, { headers: { "content-type": "image/webp", "content-length": "3", "x-file-name": "Slide.webp" }, body: bytes });
  const fileId = ((await uploaded.json()) as { data: { file: { id: string } } }).data.file.id;
  const meetingId = crypto.randomUUID();
  run("INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, recorded_by, created_at, updated_at) VALUES (?, ?, ?, 'ready', ?, ?, '2026-12-23T10:00:00.000Z', '2026-12-23T10:00:00.000Z')", meetingId, ORG_A, pageUuid(pageId), OWNER.subjectId, BUILDER.subjectId);
  run("INSERT INTO kg_snapshots (id, org_id, meeting_id, file_id, at_ms, hash, width, height, created_by, created_at) VALUES (?, ?, ?, ?, 5000, 'aa', 10, 10, ?, '2026-12-23T10:00:00.000Z')", crypto.randomUUID(), ORG_A, meetingId, uuid(fileId), BUILDER.subjectId);
  return { pageId, fileId };
}

const remove = (fileIds: unknown, init: { org?: string; caller?: string; host?: string } = {}) =>
  request("POST", "/v1/internal/pages/files/delete", {
    headers: { "content-type": "application/json", ...(init.caller === "" ? {} : { "x-internal-caller": init.caller ?? "meetings-worker" }) },
    body: JSON.stringify({ orgId: init.org ?? ORG_A_PUBLIC, fileIds }),
    ...(init.host ? { host: init.host } : {}),
  });
const open = async (fileId: string, actor: Actor) => (await request("GET", `/v1/organizations/${ORG_A_PUBLIC}/files/${fileId}`, { actor })).status;

describe("deleting files for meetings-worker", () => {
  it("answers no one else, and only for the workspace named", async () => {
    const { fileId } = await pictured();
    expect((await remove([fileId], { caller: "" })).status).toBe(404);
    expect((await remove([fileId], { caller: "mcp-worker" })).status).toBe(404);
    expect((await remove([fileId], { host: "api.example.com" })).status).toBe(404);
    for (const ids of [["nope"], "file", Array(101).fill(fileId)]) expect((await remove(ids)).status).toBe(422);
    expect((await remove([fileId], { org: ORG_B_PUBLIC })).status).toBe(200);
    expect(await open(fileId, OWNER)).toBe(200);
    expect(world.files.objects.size).toBe(1);
  });

  it("takes the file and its bytes, with an address signed before; again is no error", async () => {
    const { fileId } = await pictured();
    const signed = new URL(((await (await request("GET", `/v1/organizations/${ORG_A_PUBLIC}/files/${fileId}`)).json()) as { data: { downloadUrl: string } }).data.downloadUrl);
    expect((await request("GET", signed.pathname + signed.search)).status).toBe(200);
    expect((await remove([fileId])).status).toBe(200);
    expect(await open(fileId, OWNER)).toBe(404);
    expect((await request("GET", signed.pathname + signed.search)).status).toBe(404);
    expect(world.files.objects.size).toBe(0);
    expect((await remove([fileId])).status).toBe(200);
  });

  it("takes the bytes of one that was cut off before it had a row", async () => {
    const id = crypto.randomUUID();
    const bytes = new Response(new Uint8Array(1)).body!;
    await world.files.put(`files/${ORG_A}/${id}`, bytes, 1, "image/webp");
    await remove([`file_${id.replace(/-/g, "")}`], { org: ORG_B_PUBLIC });
    expect(world.files.objects.size).toBe(1);
    await remove([`file_${id.replace(/-/g, "")}`]);
    expect(world.files.objects.size).toBe(0);
  });

  it("leaves the bytes while a copy of the page shows them, and takes them when it failed before", async () => {
    const { fileId } = await pictured();
    run("INSERT INTO kp_files (id, org_id, page_id, r2_key, name, mime, size, kind, created_by) SELECT ?, org_id, page_id, r2_key, name, mime, size, kind, created_by FROM kp_files WHERE id = ?", "99999999-9999-4999-8999-999999999999", uuid(fileId));
    expect((await remove([fileId])).status).toBe(200);
    expect(world.files.objects.size).toBe(1);
    const failing = world.files.delete.bind(world.files);
    world.files.delete = () => Promise.reject(new Error("r2 down"));
    expect((await remove([`file_${"99999999999949998999999999999999"}`])).status).toBe(503);
    expect(world.files.objects.size).toBe(1);
    world.files.delete = failing;
    expect((await remove([`file_${"99999999999949998999999999999999"}`])).status).toBe(200);
    expect(world.files.objects.size).toBe(0);
  });

  it("a page deleted for good takes what says they were pictures too", async () => {
    const { pageId } = await pictured();
    await world.call("DELETE", `/pages/${pageId}`);
    await world.call("DELETE", `/pages/${pageId}?permanent=1`);
    expect(world.database.count("kg_snapshots")).toBe(0);
    expect(world.files.objects.size).toBe(0);
  });
});

describe("KY-2: taking them out of the page with the file", () => {
  const image = (fileId: string, more: object = {}) => ({ type: "image", props: { url: `keeper://file/${fileId}` }, ...more });
  const blocksOf = async (pageId: string) => (await world.call("GET", `/pages/${pageId}/content`)).body.data.blocks as Array<{ id: string; type: string; children?: unknown[] }>;
  const removeAs = (fileId: string) =>
    request("POST", "/v1/internal/pages/files/delete", { headers: { "content-type": "application/json", "x-internal-caller": "meetings-worker" }, body: JSON.stringify({ orgId: ORG_A_PUBLIC, fileIds: [fileId], by: BUILDER.subjectId }) });
  const types = (blocks: unknown): unknown[] => (blocks as Array<{ type: string; children?: unknown[] }>).map((b) => (b.children?.length ? [b.type, types(b.children)] : b.type));

  it("keeps what is nested under one, and a column it stood alone in", async () => {
    const { pageId, fileId } = await pictured();
    const other = `file_${"e".repeat(12)}4eee8${"e".repeat(15)}`;
    const text = (content: string) => ({ type: "paragraph", content });
    const added = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: {
        blocks: [
          text("Before"),
          image(fileId),
          image(fileId, { children: [text("Nested")] }),
          image(other),
          { type: "columnList", children: [{ type: "column", children: [image(fileId)] }, { type: "column", children: [text("Right"), image(fileId)] }] },
        ],
      },
    });
    expect(added.status).toBeLessThan(300);
    expect((await removeAs(fileId)).status).toBe(200);
    const after = await blocksOf(pageId);
    expect(JSON.stringify(after)).not.toContain(fileId);
    // The first is a new page's own empty line.
    expect(types(after)).toEqual(["paragraph", "paragraph", ["paragraph", ["paragraph"]], "image", ["columnList", [["column", ["paragraph"]], ["column", ["paragraph"]]]]]);
    expect(JSON.stringify(after)).toMatch(/Before.*Nested.*Right/);
    // Once more is no error and no write.
    const seq = () => world.database.db.prepare("SELECT seq FROM kp_page_docs WHERE page_id = ?").get(pageUuid(pageId));
    const was = seq();
    expect((await removeAs(fileId)).status).toBe(200);
    expect(seq()).toEqual(was);
  });

  it("two at the same moment, in one column or of one picture, lose nothing beside them", async () => {
    const { pageId, fileId } = await pictured();
    const text = (content: string) => ({ type: "paragraph", content });
    const send = async () => ((await (await request("POST", `/v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/files`, { headers: { "content-type": "image/webp", "content-length": "1" }, body: new Uint8Array(1) })).json()) as { data: { file: { id: string } } }).data.file.id;
    const second = await send();
    const right = { type: "column", children: [text("Right")] };
    await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { blocks: [{ type: "columnList", children: [{ type: "column", children: [image(fileId), image(second)] }, right] }, image(fileId, { children: [text("Nested")] }), text("After")] },
    });
    const during = async (first: string, then: string) => {
      let once = true;
      world.database.intercept = async (query) => {
        if (!once || !/kp_page_docs/.test(query) || !/^\s*(INSERT|UPDATE)/i.test(query)) return;
        once = false;
        expect((await removeAs(then)).status).toBe(200);
      };
      expect((await removeAs(first)).status).toBe(200);
      world.database.intercept = null;
      expect(once).toBe(false);
    };
    await during(fileId, second);
    const after = await blocksOf(pageId);
    expect(JSON.stringify(after)).toMatch(/Right.*Nested.*After/);
    expect(JSON.stringify(after)).not.toContain("keeper://file/");
    expect(types(after)).toEqual(["paragraph", ["columnList", [["column", ["paragraph"]], ["column", ["paragraph"]]]], ["paragraph", ["paragraph"]], "paragraph"]);

    const third = await send();
    await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks: [{ type: "columnList", children: [{ type: "column", children: [image(third)] }, { type: "column", children: [text("Kept")] }] }] } });
    await during(third, third);
    expect(JSON.stringify(await blocksOf(pageId))).toContain("Kept");
  });

  it("is asked for again when the page could not be read just then", async () => {
    const { pageId, fileId } = await pictured();
    await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks: [image(fileId)] } });
    world.database.intercept = (query) => {
      if (/FROM kp_page_docs|JOIN kp_page_docs/.test(query)) throw new Error("d1 down");
    };
    expect((await removeAs(fileId)).status).toBe(503);
    world.database.intercept = null;
    expect((await removeAs(fileId)).status).toBe(200);
    expect(JSON.stringify(await blocksOf(pageId))).not.toContain(fileId);
  });

  it("leaves the page alone when no one is named, and goes on when it is in the trash", async () => {
    const [kept, trashed] = [await pictured(), await pictured()];
    for (const { pageId, fileId } of [kept, trashed]) await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks: [image(fileId)] } });
    await remove([kept.fileId]);
    expect(JSON.stringify(await blocksOf(kept.pageId))).toContain(kept.fileId);
    await world.call("DELETE", `/pages/${trashed.pageId}`);
    expect((await removeAs(trashed.fileId)).status).toBe(200);
    expect(await open(trashed.fileId, OWNER)).toBe(404);
  });
});

describe("an id chosen before the file is made", () => {
  it("is meetings-worker's to choose, and no one else's", async () => {
    const pageId = (await world.call("POST", "/pages", { body: { title: "Demo" } })).body.data.page.id as string;
    const chosen = `file_${"ab".repeat(6)}4${"c".repeat(3)}8${"d".repeat(15)}`;
    const send = async (headers: Record<string, string>, host?: string) => {
      const res = await request("POST", `/v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/files`, { headers: { "content-type": "image/webp", "content-length": "1", "x-file-id": chosen, ...headers }, body: new Uint8Array(1), ...(host ? { host } : {}) });
      return ((await res.json()) as { data: { file: { id: string } } }).data.file.id;
    };
    expect(await send({})).not.toBe(chosen);
    expect(await send({ "x-internal-caller": "meetings-worker" }, "api.example.com")).not.toBe(chosen);
    expect(await send({ "x-internal-caller": "meetings-worker" })).toBe(chosen);
  });
});

describe("where what was recorded is kept to who recorded it", () => {
  const inZip = async (pageId: string, actor: Actor) => {
    const res = await request("GET", `/v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/export?format=markdown&subtree=1`, { actor });
    expect(res.status).toBe(200);
    return Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer()))).filter((name) => name.endsWith(".webp")).length;
  };

  it("nor does it go into a copy someone else makes of a page that names it", async () => {
    const { fileId } = await pictured();
    run("UPDATE kg_meetings SET recorded_by = ?", OWNER.subjectId);
    const as = { actor: BUILDER };
    const template = (await world.call("POST", "/pages", { ...as, body: { title: "Mine" } })).body.data.page.id as string;
    await world.call("POST", `/pages/${template}/blocks`, { ...as, body: { blocks: [{ type: "image", props: { url: `keeper://file/${fileId}` } }] } });
    await world.call("PUT", `/pages/${template}/template`, as);
    const inCopy = async () => {
      const made = (await world.call("POST", `/templates/${template}/use`, { ...as, body: {} })).body.data.page.id as string;
      return JSON.stringify((await world.call("GET", `/pages/${made}/content`, as)).body.data.blocks).includes(fileId);
    };
    expect(await inCopy()).toBe(false);
    run("INSERT INTO kg_workspace_prefs (org_id, transcript_sharing) VALUES (?, 'recorder')", ORG_A);
    // The copy names the same file, which stays closed.
    expect(await inCopy()).toBe(true);
    expect(await open(fileId, BUILDER)).toBe(404);
  });

  it("others get neither the picture nor its copy in an export, until it is in the notes", async () => {
    const { pageId, fileId } = await pictured();
    expect(await open(fileId, VIEWER)).toBe(200);
    expect(await inZip(pageId, VIEWER)).toBe(1);
    run("INSERT INTO kg_workspace_prefs (org_id, transcript_sharing) VALUES (?, 'recorder')", ORG_A);
    expect(await open(fileId, VIEWER)).toBe(404);
    expect(await inZip(pageId, VIEWER)).toBe(0);
    for (const actor of [OWNER, BUILDER]) {
      expect(await open(fileId, actor)).toBe(200);
      expect(await inZip(pageId, actor)).toBe(1);
    }
    const { withheldSnapshotFiles } = await import("@saas/db/meetings");
    let bound = 0;
    const executor = { execute: (_sql: string, params: unknown[] = []) => ((bound = params.length), Promise.resolve({ rows: [], rowCount: 0 })) };
    // An export asks of up to 2,000 at once; D1 binds 100 values.
    await withheldSnapshotFiles(executor as never, ORG_A, Array.from({ length: 2000 }, () => crypto.randomUUID()), VIEWER.subjectId);
    expect(bound).toBeLessThan(10);
    // On the page it is the page's.
    run("INSERT INTO kp_blocks (page_id, id, org_id, position, type, props) VALUES (?, 'b1', ?, 0, 'image', ?)", pageUuid(pageId), ORG_A, JSON.stringify({ url: `keeper://file/${fileId}` }));
    expect(await open(fileId, VIEWER)).toBe(200);
    expect(await inZip(pageId, VIEWER)).toBe(1);
  });
});
