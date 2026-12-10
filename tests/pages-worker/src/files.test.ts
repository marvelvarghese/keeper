import * as Y from "yjs";
import { FILE_MAX_BYTES, PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { signFileUrl } from "@pages-worker/files/signing";
import { route } from "@pages-worker/router";
import {
  BUILDER,
  createWorld,
  fromBase64,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
  OUTSIDER,
  OWNER,
  pageUuid,
  VIEWER,
  type Actor,
  type Envelope,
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
): Promise<string> {
  const res = await world.call("POST", "/pages", { body, actor, org });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function uploadBytes(
  pageId: string,
  bytes: Uint8Array,
  options: {
    mime?: string | null;
    declaredLength?: number | null;
    name?: string;
    actor?: Actor;
    org?: string;
  } = {},
): Promise<{ status: number; body: Envelope }> {
  const actor = options.actor ?? OWNER;
  const org = options.org ?? ORG_A_PUBLIC;
  const headers: Record<string, string> = {
    "x-request-id": "req_upload",
    "x-actor-subject-id": actor.subjectId,
    "x-actor-subject-type": actor.subjectType,
  };
  if (options.mime !== null) {
    headers["content-type"] = options.mime ?? "image/png";
  }
  if (options.declaredLength !== null) {
    headers["content-length"] = String(options.declaredLength ?? bytes.byteLength);
  }
  if (options.name !== undefined) {
    headers["x-file-name"] = encodeURIComponent(options.name);
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) controller.enqueue(bytes);
      controller.close();
    },
  });
  const req = new Request(`https://pages.internal/v1/organizations/${org}/pages/${pageId}/files`, {
    method: "POST",
    headers,
    body: stream,
    duplex: "half",
  } as RequestInit);
  const res = await route(req, world.env);
  return { status: res.status, body: (await res.json()) as Envelope };
}

describe("POST /pages/{id}/files", () => {
  it("streams bytes to FileStore, stores kp_files row after bytes, and audits without r2Key", async () => {
    const pageId = await createPage({ title: "Media" });
    const payload = new TextEncoder().encode("fake-png-bytes-12345");
    const res = await uploadBytes(pageId, payload, { mime: "image/png", name: "photo 1.png" });

    expect(res.status).toBe(201);
    const file = res.body.data.file;
    expect(file.id).toMatch(/^file_[0-9a-f]{32}$/);
    expect(file.orgId).toBe(ORG_A_PUBLIC);
    expect(file.pageId).toBe(pageId);
    expect(file.name).toBe("photo 1.png");
    expect(file.mime).toBe("image/png");
    expect(file.size).toBe(payload.byteLength);
    expect(file.kind).toBe("image");
    expect(file.url).toBe(`keeper://file/${file.id}`);

    expect(world.files.objects.size).toBe(1);
    expect(world.database.count("kp_files")).toBe(1);

    // Audit event recorded with public IDs and never r2Key.
    const auditRow = world.database.db
      .prepare(`SELECT type, payload FROM events_event_log WHERE type = 'file.uploaded'`)
      .get() as { type: string; payload: string } | undefined;
    expect(auditRow).toBeDefined();
    const auditPayload = JSON.parse(auditRow!.payload) as Record<string, unknown>;
    expect(auditPayload.fileId).toBe(file.id);
    expect(auditPayload.r2Key).toBeUndefined();
    expect(auditPayload.r2_key).toBeUndefined();
  });

  it("writes no kp_files row when FileStore.put fails", async () => {
    const pageId = await createPage({ title: "Store fail" });
    world.files.failNextPut = new Error("R2 unavailable");
    const res = await uploadBytes(pageId, new Uint8Array([1, 2, 3]), { mime: "image/png" });
    expect(res.status).toBe(503);
    expect(world.database.count("kp_files")).toBe(0);
    expect(world.files.objects.size).toBe(0);
  });

  it("deletes the stored object if the DB insert fails (page trashed mid-upload)", async () => {
    const pageId = await createPage({ title: "Race" });
    world.database.intercept = (query) => {
      if (query.includes("INSERT INTO kp_files")) {
        world.database.db
          .prepare(`UPDATE kp_pages SET trashed_at = '2026-12-10T00:00:00.000Z' WHERE id = ?`)
          .run(pageUuid(pageId));
      }
    };
    const res = await uploadBytes(pageId, new Uint8Array([1, 2, 3, 4]), { mime: "image/png" });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("page_in_trash");
    expect(world.database.count("kp_files")).toBe(0);
    expect(world.files.objects.size).toBe(0);
  });

  it("refuses over 50 MiB, missing Content-Length, missing Content-Type, and lying lengths", async () => {
    const pageId = await createPage({ title: "Limits" });

    // Missing Content-Type -> 415
    const noMime = await uploadBytes(pageId, new Uint8Array([1]), { mime: null });
    expect(noMime.status).toBe(415);
    expect(noMime.body.error?.code).toBe("unsupported_media");

    // Missing Content-Length -> 422
    const noLen = await uploadBytes(pageId, new Uint8Array([1]), { declaredLength: null });
    expect(noLen.status).toBe(422);

    // Declared > 50 MiB -> 413 without touching store
    const tooBig = await uploadBytes(pageId, new Uint8Array([1]), {
      declaredLength: FILE_MAX_BYTES + 1,
    });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error?.code).toBe("file_too_large");

    // Lying length: body longer than declared -> 413, nothing stored, no row
    const longer = await uploadBytes(pageId, new Uint8Array([1, 2, 3, 4, 5]), {
      declaredLength: 3,
    });
    expect(longer.status).toBe(413);
    expect(longer.body.error?.code).toBe("file_too_large");

    // Lying length: body shorter than declared -> 422, nothing stored, no row
    const shorter = await uploadBytes(pageId, new Uint8Array([1, 2]), {
      declaredLength: 10,
    });
    expect(shorter.status).toBe(422);

    expect(world.files.objects.size).toBe(0);
    expect(world.database.count("kp_files")).toBe(0);
  });

  it("denies viewer and outsider uploads with 404", async () => {
    const pageId = await createPage({ title: "Auth" });
    const viewerRes = await uploadBytes(pageId, new Uint8Array([1, 2]), { actor: VIEWER });
    expect(viewerRes.status).toBe(404);

    const outsiderRes = await uploadBytes(pageId, new Uint8Array([1, 2]), { actor: OUTSIDER });
    expect(outsiderRes.status).toBe(404);
    expect(world.database.count("kp_files")).toBe(0);
  });
});

describe("GET /files/{id} and signed content downloads", () => {
  it("returns a one-hour signed URL that downloads with no auth headers and supports Range", async () => {
    const pageId = await createPage({ title: "Download" });
    const payload = new TextEncoder().encode("0123456789abcdef");
    const up = await uploadBytes(pageId, payload, { mime: "image/png", name: "pic.png" });
    const fileId = up.body.data.file.id as string;

    const meta = await world.call("GET", `/files/${fileId}`, { actor: VIEWER });
    expect(meta.status).toBe(200);
    expect(meta.body.data.downloadUrl).toMatch(
      new RegExp(`^https://edge\\.test/v1/files/${fileId}/content\\?exp=\\d+&sig=[A-Za-z0-9_-]+$`),
    );

    const expMs = Date.parse(meta.body.data.expiresAt as string);
    expect(expMs - Date.now()).toBeGreaterThan(3500 * 1000);
    expect(expMs - Date.now()).toBeLessThanOrEqual(3605 * 1000);

    // Download without any actor/auth headers
    const dl = await route(new Request(meta.body.data.downloadUrl as string), world.env);
    expect(dl.status).toBe(200);
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(payload);
    expect(dl.headers.get("content-type")).toBe("image/png");
    expect(dl.headers.get("content-disposition")).toContain("inline;");
    expect(dl.headers.get("x-content-type-options")).toBe("nosniff");
    expect(dl.headers.get("content-security-policy")).toBe("sandbox");
    expect(dl.headers.get("cache-control")).toMatch(/^private, max-age=\d+$/);

    // Range request -> 206 Partial Content
    const partial = await route(
      new Request(meta.body.data.downloadUrl as string, { headers: { range: "bytes=2-5" } }),
      world.env,
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/16");
    expect(await partial.text()).toBe("2345");
  });

  it("refuses a tampered signature, an expired URL, and cross-org GET with 404", async () => {
    const pageId = await createPage({ title: "Security" });
    const up = await uploadBytes(pageId, new TextEncoder().encode("secret"), { mime: "image/png" });
    const fileId = up.body.data.file.id as string;

    // Cross-org GET -> 404
    const cross = await world.call("GET", `/files/${fileId}`, {
      actor: OUTSIDER,
      org: ORG_B_PUBLIC,
    });
    expect(cross.status).toBe(404);

    const meta = await world.call("GET", `/files/${fileId}`);
    const url = new URL(meta.body.data.downloadUrl as string);

    // Flip one character of sig -> 404
    const origSig = url.searchParams.get("sig")!;
    const badSig = (origSig[0] === "A" ? "B" : "A") + origSig.slice(1);
    url.searchParams.set("sig", badSig);
    const badRes = await route(new Request(url.toString()), world.env);
    expect(badRes.status).toBe(404);

    // Valid signature but expired exp -> 404
    const expiredExp = Math.floor(Date.now() / 1000) - 10;
    const expiredSig = await signFileUrl(
      world.env.FILE_URL_SECRET!,
      fileId,
      ORG_A_PUBLIC,
      expiredExp,
    );
    const expiredRes = await route(
      new Request(`https://edge.test/v1/files/${fileId}/content?exp=${expiredExp}&sig=${expiredSig}`),
      world.env,
    );
    expect(expiredRes.status).toBe(404);
  });

  it("serves SVG and HTML as attachments with nosniff and sandbox CSP", async () => {
    const pageId = await createPage({ title: "Risky" });
    for (const [mime, name] of [
      ["image/svg+xml", "vector.svg"],
      ["text/html", "page.html"],
    ] as const) {
      const up = await uploadBytes(pageId, new TextEncoder().encode("<script>alert(1)</script>"), {
        mime,
        name,
      });
      const fileId = up.body.data.file.id as string;
      const meta = await world.call("GET", `/files/${fileId}`);
      const dl = await route(new Request(meta.body.data.downloadUrl as string), world.env);
      expect(dl.status).toBe(200);
      expect(dl.headers.get("content-type")).toBe(mime);
      expect(dl.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(dl.headers.get("x-content-type-options")).toBe("nosniff");
      expect(dl.headers.get("content-security-policy")).toBe("sandbox");
    }
  });
});

describe("Purging a page deletes its files", () => {
  it("removes stored objects, soft-deletes kp_files, and invalidates signed URLs", async () => {
    const parentId = await createPage({ title: "Parent" });
    const childId = await createPage({ title: "Child", parentId });

    const upParent = await uploadBytes(parentId, new TextEncoder().encode("p"), { mime: "image/png" });
    const upChild = await uploadBytes(childId, new TextEncoder().encode("c"), { mime: "image/png" });
    const childFileId = upChild.body.data.file.id as string;
    const meta = await world.call("GET", `/files/${childFileId}`);
    const downloadUrl = meta.body.data.downloadUrl as string;

    expect(world.files.objects.size).toBe(2);

    // Trash then purge parent
    expect((await world.call("DELETE", `/pages/${parentId}`)).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${parentId}?permanent=1`)).status).toBe(200);

    expect(world.files.objects.size).toBe(0);
    expect(world.database.count("kp_files", "deleted_at IS NULL")).toBe(0);
    expect(world.database.count("kp_files", "deleted_at IS NOT NULL")).toBe(2);

    // Signed URL now returns 404
    const dl = await route(new Request(downloadUrl), world.env);
    expect(dl.status).toBe(404);
    expect(upParent.status).toBe(201);
  });

  it("does not delete R2 objects of a child page restored concurrently before purge batch", async () => {
    const parentId = await createPage({ title: "Parent" });
    const childId = await createPage({ title: "Child", parentId });

    await uploadBytes(parentId, new TextEncoder().encode("parent-bytes"), { mime: "image/png" });
    const upChild = await uploadBytes(childId, new TextEncoder().encode("child-bytes"), { mime: "image/png" });
    const childFileId = upChild.body.data.file.id as string;

    // Trash child first (so it has trashed_root = child), then trash parent
    expect((await world.call("DELETE", `/pages/${childId}`)).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${parentId}`)).status).toBe(200);

    // Simulate child being restored right before the purge batch runs
    let restored = false;
    world.database.intercept = (query) => {
      if (!restored && query.includes("UPDATE kp_files SET deleted_at")) {
        restored = true;
        world.database.db
          .prepare(
            `UPDATE kp_pages SET trashed_at = NULL, trashed_root = NULL, parent_id = NULL, position = 'z9' WHERE id = ?`,
          )
          .run(pageUuid(childId));
      }
    };

    expect((await world.call("DELETE", `/pages/${parentId}?permanent=1`)).status).toBe(200);
    world.database.intercept = null;

    // Parent's file was deleted, but restored child's file AND R2 object survive intact!
    expect(world.files.objects.size).toBe(1);
    const meta = await world.call("GET", `/files/${childFileId}`);
    expect(meta.status).toBe(200);
    const dl = await route(new Request(meta.body.data.downloadUrl as string), world.env);
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe("child-bytes");
  });
});

describe("Cover validation on PATCH /pages/{id}", () => {
  it("accepts preset:<name>, null, and a workspace file id, and rejects invalid covers", async () => {
    const pageId = await createPage({ title: "Covered" });
    const up = await uploadBytes(pageId, new TextEncoder().encode("img"), { mime: "image/png" });
    const fileId = up.body.data.file.id as string;

    expect((await world.call("PATCH", `/pages/${pageId}`, { body: { cover: "preset:dusk" } })).status).toBe(200);
    expect((await world.call("PATCH", `/pages/${pageId}`, { body: { cover: fileId } })).status).toBe(200);
    expect((await world.call("PATCH", `/pages/${pageId}`, { body: { cover: null } })).status).toBe(200);

    expect((await world.call("PATCH", `/pages/${pageId}`, { body: { cover: "preset:nope" } })).status).toBe(422);
    expect((await world.call("PATCH", `/pages/${pageId}`, { body: { cover: "https://evil.example/a.png" } })).status).toBe(422);
    expect(
      (
        await world.call("PATCH", `/pages/${pageId}`, {
          body: { cover: "file_00000000000000000000000000000000" },
        })
      ).status,
    ).toBe(422);
  });
});

describe("POST /pages/{id}/seed", () => {
  it("seeds a page left at seq 0 and is a no-op once seeded", async () => {
    const pageId = await createPage({ title: "Unseeded" });
    // Simulate a page whose initial seed failed (no kp_page_docs row -> seq 0).
    world.database.db.prepare(`DELETE FROM kp_page_docs WHERE page_id = ?`).run(pageUuid(pageId));
    world.database.db.prepare(`DELETE FROM kp_blocks WHERE page_id = ?`).run(pageUuid(pageId));

    const before = await world.call("GET", `/pages/${pageId}/doc`);
    expect(before.body.data.seq).toBe(0);

    const seeded = await world.call("POST", `/pages/${pageId}/seed`, { actor: BUILDER });
    expect(seeded.status).toBe(200);
    expect(seeded.body.data.seq).toBe(1);

    // Second seed is a no-op
    const again = await world.call("POST", `/pages/${pageId}/seed`, { actor: BUILDER });
    expect(again.status).toBe(200);
    expect(again.body.data.seq).toBe(1);

    // Viewer cannot seed
    const deniedRes = await world.call("POST", `/pages/${pageId}/seed`, { actor: VIEWER });
    expect(deniedRes.status).toBe(404);
  });

  it("handles two concurrent seeds at seq 0 and ends with exactly one root", async () => {
    const pageId = await createPage({ title: "Concurrent seed" });
    world.database.db.prepare(`DELETE FROM kp_page_docs WHERE page_id = ?`).run(pageUuid(pageId));
    world.database.db.prepare(`DELETE FROM kp_blocks WHERE page_id = ?`).run(pageUuid(pageId));

    // Synchronize both requests right after they read seq = 0 so both race to save expectedSeq = 0.
    let reads = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.database.intercept = (query) => {
      if (query.includes("LEFT JOIN kp_page_docs")) {
        reads++;
        if (reads === 1) return gate;
        if (reads === 2) {
          world.database.intercept = null;
          release();
        }
      }
      return undefined;
    };

    const [a, b] = await Promise.all([
      world.call("POST", `/pages/${pageId}/seed`, { actor: OWNER }),
      world.call("POST", `/pages/${pageId}/seed`, { actor: BUILDER }),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.data.seq).toBe(1);
    expect(b.body.data.seq).toBe(1);

    // Verify the stored Yjs doc has exactly ONE root blockGroup
    const docRes = await world.call("GET", `/pages/${pageId}/doc`);
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, fromBase64(docRes.body.data.state as string));
    const fragment = ydoc.getXmlFragment(PAGE_DOC_FRAGMENT);
    const rootGroups = fragment
      .toArray()
      .filter((node) => node instanceof Y.XmlElement && node.nodeName === "blockGroup");
    expect(rootGroups).toHaveLength(1);
  });
});
