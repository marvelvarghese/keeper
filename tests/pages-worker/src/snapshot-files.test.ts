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

describe("where what was recorded is kept to who recorded it", () => {
  const inZip = async (pageId: string, actor: Actor) => {
    const res = await request("GET", `/v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/export?format=markdown&subtree=1`, { actor });
    expect(res.status).toBe(200);
    return Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer()))).filter((name) => name.endsWith(".webp")).length;
  };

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
    // On the page it is the page's.
    run("INSERT INTO kp_blocks (page_id, id, org_id, position, type, props) VALUES (?, 'b1', ?, 0, 'image', ?)", pageUuid(pageId), ORG_A, JSON.stringify({ url: `keeper://file/${fileId}` }));
    expect(await open(fileId, VIEWER)).toBe(200);
    expect(await inZip(pageId, VIEWER)).toBe(1);
  });
});
