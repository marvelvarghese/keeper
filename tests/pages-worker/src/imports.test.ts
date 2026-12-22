// KR-4: import jobs. A zip is uploaded, and runImportStep — what the ImportJob
// Durable Object's alarm calls — is run here in a loop, against the real
// router, repository and merge on node:sqlite.

import { zipSync, strToU8, deflateSync } from "fflate";
import type { Uuid } from "@saas/db/ids";
import { runImportStep, sweepStaleImports, type StepOptions } from "@pages-worker/imports/runner";
import { parseMarkdownBounded } from "@pages-worker/imports/content";
import { readCentralDirectory, readEntry, normalizeEntryPath, ZipError } from "@pages-worker/imports/zip";
import { planImport } from "@pages-worker/imports/plan";
import { route } from "@pages-worker/router";
import { BUILDER, createWorld, OWNER, VIEWER, ORG_A, ORG_A_PUBLIC, pageUuid, type Actor, type Envelope, type World } from "./harness.js";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

// A real 1×1 PNG.
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

async function upload(
  zip: Uint8Array,
  options: { actor?: Actor; query?: string; name?: string } = {},
): Promise<{ status: number; body: Envelope }> {
  const actor = options.actor ?? OWNER;
  const res = await route(
    new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/imports${options.query ?? "?source=markdown"}`, {
      method: "POST",
      headers: {
        "x-request-id": "req_import",
        "x-actor-subject-id": actor.subjectId,
        "x-actor-subject-type": actor.subjectType,
        "content-type": "application/zip",
        "content-length": String(zip.byteLength),
        "x-file-name": encodeURIComponent(options.name ?? "Notes.zip"),
      },
      body: zip,
    }),
    world.env,
  );
  return { status: res.status, body: (await res.json()) as Envelope };
}

function jobUuid(publicId: string): Uuid {
  return pageUuid(publicId);
}

async function runToEnd(jobId: string, options: StepOptions = {}, maxSteps = 500): Promise<number> {
  for (let steps = 1; steps <= maxSteps; steps++) {
    if ((await runImportStep(world.env, jobUuid(jobId), options)) === "finished") return steps;
  }
  throw new Error("the import did not finish");
}

async function job(jobId: string) {
  const res = await world.call("GET", `/imports/${jobId}`);
  expect(res.status).toBe(200);
  return res.body.data.importJob;
}

async function children(parentId: string): Promise<Array<{ id: string; title: string }>> {
  const res = await world.call("GET", `/pages?parent=${parentId}`);
  expect(res.status).toBe(200);
  return res.body.data.pages;
}

async function blocks(pageId: string): Promise<Array<{ id: string; type: string; props: Record<string, unknown>; content: unknown }>> {
  const res = await world.call("GET", `/pages/${pageId}/content`);
  expect(res.status).toBe(200);
  return res.body.data.blocks;
}

/** 20 Markdown files in three folders, with images, links between them, and a folder that is only images. */
function markdownFolder(): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const folder of ["Projects", "Journal", "Reading"]) {
    for (let i = 1; i <= 6; i++) {
      files[`Vault/${folder}/${folder} note ${i}.md`] = strToU8(`# ${folder} ${i}\n\nSome **text** in ${folder} ${i}.\n`);
    }
  }
  files["Vault/Projects.md"] = strToU8(
    "---\ntitle: \"All projects\"\ntags: [a]\n---\n\nSee [the first](Projects/Projects%20note%201.md) and [reading](Reading/Reading%20note%202.md#top).\n\n![Diagram](images/diagram.png)\n\n[evil](javascript:alert(1)) and [outside](../../etc/passwd) and [web](https://example.com/x)\n\n<script>alert(1)</script>\n",
  );
  files["Vault/Home.md"] = strToU8("# Home\n\n![Logo](images/logo.png)\n");
  files["Vault/images/diagram.png"] = PNG;
  files["Vault/images/logo.png"] = PNG;
  files["Vault/.DS_Store"] = strToU8("junk");
  files["Vault/setup.exe"] = strToU8("MZ");
  return zipSync(files);
}

describe("POST /imports", () => {
  it("records a queued job, stores the zip, and answers 202", async () => {
    const res = await upload(markdownFolder());
    expect(res.status).toBe(202);
    const created = res.body.data.importJob;
    expect(created.id).toMatch(/^imp_[0-9a-f]{32}$/);
    expect(created).toMatchObject({ source: "markdown", state: "queued", fileName: "Notes.zip", total: 0, done: 0 });
    expect([...world.files.objects.keys()].some((k) => k.startsWith(`imports/${ORG_A}/`))).toBe(true);
    expect(world.database.count("events_event_log", "type = 'import.started'")).toBe(1);
  });

  it("refuses a viewer (404), a bad source (422), a missing length and an oversized zip", async () => {
    expect((await upload(markdownFolder(), { actor: VIEWER })).status).toBe(404);
    expect((await upload(markdownFolder(), { query: "?source=word" })).status).toBe(422);
    const big = await route(
      new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/imports`, {
        method: "POST",
        headers: {
          "x-actor-subject-id": OWNER.subjectId,
          "x-actor-subject-type": "user",
          "content-length": String(200 * 1024 * 1024),
        },
        body: new Uint8Array(10),
      }),
      world.env,
    );
    expect(big.status).toBe(413);
  });

  it("is a person's: an agent or service principal cannot start or read one, and others cannot see it", async () => {
    const res = await upload(markdownFolder());
    const id = res.body.data.importJob.id as string;
    expect((await upload(markdownFolder(), { actor: { subjectId: "sp_00000000000000000000000000000006", subjectType: "service_principal" } })).status).toBe(404);
    expect((await world.call("GET", `/imports/${id}`, { actor: BUILDER })).status).toBe(404);
    const list = await world.call("GET", "/imports", { actor: BUILDER });
    expect(list.body.data.importJobs).toEqual([]);
    expect((await world.call("GET", "/imports")).body.data.importJobs).toHaveLength(1);
  });

  it("allows two active imports a member and three a workspace, and refuses more with 429", async () => {
    expect((await upload(markdownFolder())).status).toBe(202);
    expect((await upload(markdownFolder())).status).toBe(202);
    const third = await upload(markdownFolder());
    expect(third.status).toBe(429);
    expect(third.body.error?.code).toBe("too_many_imports");
    expect((await upload(markdownFolder(), { actor: BUILDER })).status).toBe(202);
    expect((await upload(markdownFolder(), { actor: BUILDER })).status).toBe(429);
    // The refused uploads left no job and no zip.
    expect(world.database.count("kp_import_jobs")).toBe(3);
    expect([...world.files.objects.keys()].filter((k) => k.startsWith("imports/"))).toHaveLength(3);
  });

  it("does not count a job that has not moved for an hour, and the daily sweep fails it and drops its zip", async () => {
    const first = await upload(markdownFolder());
    await upload(markdownFolder());
    world.database.db.prepare("UPDATE kp_import_jobs SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(
      pageUuid(first.body.data.importJob.id),
    );
    expect((await upload(markdownFolder())).status).toBe(202);
    const swept = await sweepStaleImports(world.env, new Date());
    expect(swept).toBe(1);
    const row = world.database.db.prepare("SELECT state, errors, zip_key FROM kp_import_jobs WHERE id = ?").get(
      pageUuid(first.body.data.importJob.id),
    ) as { state: string; errors: string; zip_key: string };
    expect(row.state).toBe("failed");
    expect(row.errors).toContain("did not resume");
    expect(world.files.objects.has(row.zip_key)).toBe(false);
  });
});

describe("a Markdown folder", () => {
  it("imports with its tree, images, links and front-matter title, and drops what is not safe", async () => {
    const res = await upload(markdownFolder());
    const id = res.body.data.importJob.id as string;
    const steps = await runToEnd(id);
    expect(steps).toBeGreaterThan(3);

    const finished = await job(id);
    expect(finished.state).toBe("done");
    // 18 notes + Projects.md + Home.md + 2 folders (Journal, Reading) + 2 images.
    expect(finished.total).toBe(24);
    expect(finished.done).toBe(24);
    expect(finished.errors).toEqual([{ path: "setup.exe", reason: "Skipped: .exe files are not imported" }]);
    expect(finished.rootPageId).toMatch(/^pg_/);

    // The single top folder is the root; its folders and files are its pages.
    const root = await world.call("GET", `/pages/${finished.rootPageId}`);
    expect(root.body.data.page.title).toBe("Vault");
    const top = await children(finished.rootPageId);
    expect(top.map((p) => p.title).sort()).toEqual(["All projects", "Home", "Journal", "Reading"]);
    const projects = top.find((p) => p.title === "All projects")!;
    expect((await children(projects.id)).map((p) => p.title)).toEqual([
      "Projects note 1", "Projects note 2", "Projects note 3", "Projects note 4", "Projects note 5", "Projects note 6",
    ]);
    const journal = top.find((p) => p.title === "Journal")!;
    expect(await children(journal.id)).toHaveLength(6);

    // Content: the first update made the root, no seed paragraph above it.
    const note = (await children(journal.id))[0]!;
    const noteBlocks = await blocks(note.id);
    expect(noteBlocks[0]).toMatchObject({ type: "heading" });

    const projectBlocks = await blocks(projects.id);
    const json = JSON.stringify(projectBlocks);
    const firstNote = (await children(projects.id))[0]!;
    const reading2 = (await children(top.find((p) => p.title === "Reading")!.id))[1]!;
    expect(json).toContain(`"pageId":"${firstNote.id}"`);
    expect(json).toContain(`"pageId":"${reading2.id}"`);
    expect(json).not.toContain("javascript:");
    expect(json).not.toContain("etc/passwd\"");
    expect(json).toContain("https://example.com/x");
    // Raw HTML is text, never markup.
    expect(projectBlocks.some((b) => b.type === "paragraph" && JSON.stringify(b.content).includes("<script>alert(1)</script>"))).toBe(true);
    const image = projectBlocks.find((b) => b.type === "image")!;
    expect(image.props.url).toMatch(/^keeper:\/\/file\/file_[0-9a-f]{32}$/);

    // The images are files of the page that owns their folder (the root here).
    expect(world.database.count("kp_files")).toBe(2);
    const fileRows = world.database.db.prepare("SELECT page_id, mime FROM kp_files").all() as Array<{ page_id: string; mime: string }>;
    expect(new Set(fileRows.map((r) => r.page_id))).toEqual(new Set([pageUuid(finished.rootPageId)]));
    expect(fileRows.every((r) => r.mime === "image/png")).toBe(true);

    // Every page has a document; the zip is gone; the finish is recorded.
    expect(world.database.count("kp_pages", "id NOT IN (SELECT page_id FROM kp_page_docs)")).toBe(0);
    expect([...world.files.objects.keys()].some((k) => k.startsWith("imports/"))).toBe(false);
    expect(world.database.count("events_event_log", "type = 'import.finished'")).toBe(1);
  });

  it("does at most 25 entries a step", async () => {
    const res = await upload(markdownFolder());
    const id = res.body.data.importJob.id as string;
    let last = 0;
    for (;;) {
      const result = await runImportStep(world.env, jobUuid(id), { maxEntries: 25 });
      const now = (await job(id)).done as number;
      expect(now - last).toBeLessThanOrEqual(25);
      last = now;
      if (result === "finished") break;
    }
    expect(last).toBe(24);
  });

  it("reads the zip by range, never whole", async () => {
    const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
      "a.md": strToU8("# A\n\n![big](big.png)\n"),
      // Stored, not deflated, so the zip is far larger than one directory read.
      "big.png": [new Uint8Array([...PNG, ...new Uint8Array(400_000)]), { level: 0 }],
    };
    const zip = zipSync(files);
    const res = await upload(zip);
    const id = res.body.data.importJob.id as string;
    const reads: Array<{ offset: number; length: number } | undefined> = [];
    const get = world.files.get.bind(world.files);
    world.files.get = async (key, range) => {
      if (key.startsWith("imports/")) reads.push(range);
      return get(key, range);
    };
    await runToEnd(id);
    expect(reads.length).toBeGreaterThan(2);
    expect(reads.every((r) => r !== undefined && r.length < zip.byteLength)).toBe(true);
  });

  it("resumes after a step dies mid-way, and writes nothing twice", async () => {
    const res = await upload(markdownFolder());
    const id = res.body.data.importJob.id as string;
    // Kill a step right after a page's content was merged, before its item
    // was marked filled — the worst moment — and then twice more elsewhere.
    let kills = 0;
    let seen = 0;
    const killAt = new Set([3, 11, 30]);
    world.database.intercept = (query) => {
      if (/UPDATE kp_import_items/.test(query) && killAt.has(++seen)) {
        kills++;
        throw new Error("evicted");
      }
    };
    await runToEnd(id, { maxEntries: 5 });
    world.database.intercept = null;
    expect(kills).toBeGreaterThan(0);

    const finished = await job(id);
    expect(finished.state).toBe("done");
    // One page per item, no duplicates; each note's heading once.
    expect(world.database.count("kp_pages")).toBe(23);
    const journal = (await children(finished.rootPageId)).find((p) => p.title === "Journal")!;
    for (const note of await children(journal.id)) {
      const headings = (await blocks(note.id)).filter((b) => b.type === "heading");
      expect(headings).toHaveLength(1);
    }
    expect(world.database.count("kp_files")).toBe(2);
  });

  it("resumes from kp_import_items when a fill crashed after its merge", async () => {
    const res = await upload(zipSync({ "One.md": strToU8("# One\n\ntext\n"), "Two.md": strToU8("# Two\n") }));
    const id = res.body.data.importJob.id as string;
    // Fail the first item update after the first document write, once.
    let merged = false;
    let killed = false;
    world.database.intercept = (query) => {
      if (/INSERT INTO kp_page_docs|kp_page_docs/.test(query) && /INSERT/.test(query)) merged = true;
      if (merged && !killed && /UPDATE kp_import_items/.test(query)) {
        killed = true;
        throw new Error("deploy");
      }
    };
    await runToEnd(id);
    world.database.intercept = null;
    expect(killed).toBe(true);
    const root = (await job(id)).rootPageId as string;
    const one = (await children(root)).find((p) => p.title === "One")!;
    const content = await blocks(one.id);
    expect(content.filter((b) => b.type === "heading")).toHaveLength(1);
    expect(content[0]!.type).toBe("heading");
  });

  it("goes under the parent it was given", async () => {
    const parent = await world.call("POST", "/pages", { body: { title: "Imports" } });
    const parentId = parent.body.data.page.id as string;
    const res = await upload(zipSync({ "a.md": strToU8("hi") }), { query: `?source=markdown&parentId=${parentId}` });
    const id = res.body.data.importJob.id as string;
    await runToEnd(id);
    const root = (await job(id)).rootPageId as string;
    expect((await children(parentId)).map((p) => p.id)).toEqual([root]);
    expect((await world.call("GET", `/pages/${root}`)).body.data.page.title).toBe("Notes");
  });

  it("keeps the archive's name out of its events under a restricted page", async () => {
    const parentId = (await world.call("POST", "/pages", { body: { title: "Private" } })).body.data.page.id as string;
    expect((await world.call("PUT", `/pages/${parentId}/restriction`)).status).toBe(200);
    const res = await upload(zipSync({ "a.md": strToU8("hi") }), { query: `?source=markdown&parentId=${parentId}` });
    await runToEnd(res.body.data.importJob.id as string);
    const payloads = world.database.db.prepare("SELECT payload FROM events_event_log WHERE type LIKE 'import.%'").all() as Array<{ payload: string }>;
    expect(payloads.map((p) => JSON.parse(p.payload) as unknown)).toEqual([
      expect.objectContaining({ parentId, fileName: null }),
      expect.objectContaining({ parentId, fileName: null }),
    ]);
  });

  it("can be canceled, and then drops the zip at once and stops", async () => {
    const res = await upload(markdownFolder());
    const id = res.body.data.importJob.id as string;
    await runImportStep(world.env, jobUuid(id));
    const canceled = await world.call("POST", `/imports/${id}/cancel`);
    expect(canceled.status).toBe(200);
    expect(canceled.body.data.importJob.state).toBe("canceled");
    expect([...world.files.objects.keys()].some((k) => k.startsWith("imports/"))).toBe(false);
    expect(await runImportStep(world.env, jobUuid(id))).toBe("finished");
    expect([...world.files.objects.keys()].some((k) => k.startsWith("imports/"))).toBe(false);
    expect((await world.call("POST", `/imports/${id}/cancel`)).status).toBe(409);
  });
});

describe("hostile zips", () => {
  it("fails a file that is not a zip, as the job's one error", async () => {
    const res = await upload(strToU8("not a zip at all, just text that is long enough"));
    const id = res.body.data.importJob.id as string;
    await runToEnd(id);
    const failed = await job(id);
    expect(failed.state).toBe("failed");
    expect(failed.errors).toEqual([{ path: "", reason: "The file is not a zip archive" }]);
  });

  it("skips traversal and absolute paths when planning", async () => {
    expect(normalizeEntryPath("../evil.md")).toBeNull();
    expect(normalizeEntryPath("a/../../evil.md")).toBeNull();
    expect(normalizeEntryPath("/etc/passwd")).toBeNull();
    expect(normalizeEntryPath("C:\\Windows\\x.md")).toBeNull();
    expect(normalizeEntryPath("a\\b\\c.md")).toBe("a/b/c.md");
    expect(normalizeEntryPath("a/./b//c.md")).toBe("a/b/c.md");
    expect(normalizeEntryPath("a/b\u0000.md")).toBeNull();

    const zip = zipSync({ "ok.md": strToU8("fine"), "x/../../evil.md": strToU8("bad"), "/abs.md": strToU8("bad") });
    const entries = await readCentralDirectory(async (o, l) => zip.slice(o, o + l), zip.byteLength, 100);
    const plan = planImport(entries, "markdown", "z.zip");
    expect(plan.items.map((i) => i.path)).toEqual(["ok.md"]);
    expect(plan.errors.map((e) => e.reason)).toEqual([
      "Skipped: not a safe path inside the zip",
      "Skipped: not a safe path inside the zip",
    ]);
  });

  it("stops an entry that inflates past the size its directory declares (a zip bomb)", async () => {
    const zip = zipSync({ "bomb.md": new Uint8Array(4 * 1024 * 1024) });
    // Rewrite the declared size, in the central directory, to 1 KB.
    const view = new DataView(zip.buffer, zip.byteOffset);
    for (let i = zip.byteLength - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 1024, true);
        break;
      }
    }
    const read = async (o: number, l: number) => zip.slice(o, o + l);
    const [entry] = await readCentralDirectory(read, zip.byteLength, 10);
    expect(entry!.usize).toBe(1024);
    await expect(readEntry(read, entry!, 5 * 1024 * 1024)).rejects.toThrow("inflates past its declared size");
    await expect(readEntry(read, { ...entry!, usize: 6 * 1024 * 1024 }, 5 * 1024 * 1024)).rejects.toBeInstanceOf(ZipError);

    const res = await upload(zip);
    const id = res.body.data.importJob.id as string;
    await runToEnd(id);
    const finished = await job(id);
    expect(finished.state).toBe("done");
    expect(finished.errors).toEqual([{ path: "bomb.md", reason: "Content not imported: The entry inflates past its declared size" }]);
  });

  it("refuses more entries than the cap, and an image that is not what its name says", async () => {
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < 12; i++) many[`f${i}.md`] = strToU8("x");
    const zip = zipSync(many);
    await expect(readCentralDirectory(async (o, l) => zip.slice(o, o + l), zip.byteLength, 10)).rejects.toThrow(
      "more than 10 entries",
    );

    const res = await upload(zipSync({ "a.md": strToU8("![x](fake.png)"), "fake.png": strToU8("<svg onload=alert(1)>") }));
    const id = res.body.data.importJob.id as string;
    await runToEnd(id);
    const finished = await job(id);
    expect(finished.errors).toEqual([{ path: "fake.png", reason: "Not imported: the file is not the image its name says" }]);
    expect(world.database.count("kp_files")).toBe(0);
    const page = (await children(finished.rootPageId))[0]!;
    // The image that was not imported is its name, as text.
    expect(JSON.stringify(await blocks(page.id))).toContain("[x]");
  });

  it("refuses a deflated entry whose checksum is wrong", async () => {
    const zip = zipSync({ "a.md": deflateSync(strToU8("x")) });
    const view = new DataView(zip.buffer, zip.byteOffset);
    for (let i = zip.byteLength - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 16, 12345, true);
        break;
      }
    }
    const read = async (o: number, l: number) => zip.slice(o, o + l);
    const [entry] = await readCentralDirectory(read, zip.byteLength, 10);
    await expect(readEntry(read, entry!, 1024)).rejects.toThrow("checksum");
  });

  it("fails the job when the member can no longer add pages there", async () => {
    const res = await upload(markdownFolder(), { actor: BUILDER });
    const id = res.body.data.importJob.id as string;
    // A viewer started nothing; simulate the builder losing access by
    // rewriting the job's creator to a viewer.
    world.database.db.prepare("UPDATE kp_import_jobs SET created_by = ?").run(VIEWER.subjectId);
    await runToEnd(id);
    const row = world.database.db.prepare("SELECT state, errors FROM kp_import_jobs").get() as { state: string; errors: string };
    expect(row.state).toBe("failed");
    expect(row.errors).toContain("You can no longer add pages there");
  });

  it("refuses a directory whose entries share bytes or claim more than the zip holds", async () => {
    const zip = zipSync({ "a.md": strToU8("aaaa"), "b.md": strToU8("bbbb") });
    const view = new DataView(zip.buffer, zip.byteOffset);
    // Point the second central-directory entry at the first entry's offset.
    const cen: number[] = [];
    for (let i = 0; i + 4 <= zip.byteLength; i++) if (view.getUint32(i, true) === 0x02014b50) cen.push(i);
    view.setUint32(cen[1]! + 42, view.getUint32(cen[0]! + 42, true), true);
    const read = async (o: number, l: number) => zip.slice(o, o + l);
    await expect(readCentralDirectory(read, zip.byteLength, 10)).rejects.toThrow("damaged");

    // A deflated entry may not claim to be far larger compressed than inflated.
    const other = zipSync({ "c.md": strToU8("c".repeat(100)) });
    const v2 = new DataView(other.buffer, other.byteOffset);
    for (let i = other.byteLength - 22; i >= 0; i--) {
      if (v2.getUint32(i, true) === 0x02014b50) {
        v2.setUint32(i + 24, 1, true);
        break;
      }
    }
    const [entry] = await readCentralDirectory(async (o, l) => other.slice(o, o + l), other.byteLength, 10).catch(() => [undefined]);
    // Either refused at the directory, or (when it fits the bound) refused when read.
    if (entry) await expect(readEntry(async (o, l) => other.slice(o, o + l), entry, 1024)).rejects.toBeInstanceOf(ZipError);
  });

  it("parses hostile Markdown in bounded pieces, and keeps an unsplittable mass as text", () => {
    let n = 0;
    const gen = () => `id-${n++}`;
    // ~900 KB of links in short paragraphs: parsed piece by piece.
    const links = Array.from({ length: 20_000 }, (_, i) => `[a](x${i})`).join("\n\n");
    const start = Date.now();
    const blocks = parseMarkdownBounded(links, gen);
    expect(blocks.length).toBe(20_000);
    expect(Date.now() - start).toBeLessThan(20_000);
    // One 200 KB paragraph with no place to cut: plain text, not parsed.
    const mass = "[a](x) ".repeat(30_000);
    const text = parseMarkdownBounded(mass, gen);
    expect(text.every((b) => b.type === "paragraph")).toBe(true);
    expect(JSON.stringify(text)).not.toContain('"type":"link"');
    // A fence is never cut, and Markdown either side of a cut still parses.
    const fenced = `# A\n\n\`\`\`\n${"x\n\n".repeat(10_000)}\`\`\`\n\n**b**`;
    const parsed = parseMarkdownBounded(fenced, gen);
    expect(parsed[0]!.type).toBe("heading");
    expect(parsed.some((b) => b.type === "codeBlock")).toBe(true);
  });

  it("accepts AVIF only with its brand, not any ISO media file", async () => {
    const avif = new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0]);
    const mp4 = new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
    const res = await upload(zipSync({ "a.md": strToU8("![x](a.avif)\n\n![y](b.avif)"), "a.avif": avif, "b.avif": mp4 }));
    const id = res.body.data.importJob.id as string;
    await runToEnd(id);
    expect((await job(id)).errors).toEqual([{ path: "b.avif", reason: "Not imported: the file is not the image its name says" }]);
    expect(world.database.count("kp_files")).toBe(1);
  });

  it("counts a step before it runs, so steps that die with their isolate fail the job", async () => {
    const res = await upload(markdownFolder());
    const id = res.body.data.importJob.id as string;
    // Four steps that died without returning, as an out-of-memory kill would leave them.
    world.database.db.prepare("UPDATE kp_import_jobs SET failures = 5").run();
    expect(await runImportStep(world.env, jobUuid(id))).toBe("finished");
    const failed = await job(id);
    expect(failed.state).toBe("failed");
    expect(failed.errors[0].reason).toBe("The import stopped after repeated errors");
  });

  it("writes into no page the member can no longer edit", async () => {
    const res = await upload(markdownFolder(), { actor: BUILDER });
    const id = res.body.data.importJob.id as string;
    // Run until the pages exist, then restrict "Journal" against the builder.
    for (let i = 0; i < 20; i++) {
      await runImportStep(world.env, jobUuid(id));
      const row = world.database.db.prepare("SELECT phase FROM kp_import_jobs").get() as { phase: string };
      if (row.phase !== "plan" && row.phase !== "create") break;
    }
    const journal = world.database.db.prepare("SELECT id FROM kp_pages WHERE title = 'Journal'").get() as { id: string };
    world.database.db
      .prepare("INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) VALUES (?, ?, ?, ?)")
      .run(journal.id, ORG_A, OWNER.subjectId, new Date().toISOString());
    await runToEnd(id);
    const finished = (await world.call("GET", `/imports/${id}`, { actor: BUILDER })).body.data.importJob;
    expect(finished.state).toBe("done");
    const refused = finished.errors.filter((e: { reason: string }) => e.reason === "Content not imported: you can no longer edit its page");
    expect(refused.map((e: { path: string }) => e.path).sort()).toEqual(
      Array.from({ length: 6 }, (_, i) => `Journal/Journal note ${i + 1}.md`),
    );
  });
});
