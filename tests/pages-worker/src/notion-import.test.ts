// KR-5: a Notion "Markdown & CSV" export imports with its tree, its images
// and its databases as tables. The export is the committed fixture under
// fixtures/notion-export, zipped here (and split into part zips, as Notion
// splits large exports).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import type { Uuid } from "@saas/db/ids";
import { cellValue, inferColumn, parseCsv, parseDateCell } from "@pages-worker/imports/csv";
import { notionTitle } from "@pages-worker/imports/plan";
import { runImportStep } from "@pages-worker/imports/runner";
import { route } from "@pages-worker/router";
import { createWorld, ORG_A_PUBLIC, OWNER, pageUuid, type Envelope, type World } from "./harness.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(__dirname, "fixtures/notion-export");

const PNG = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
);

function fixtureFiles(): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(FIXTURE, full)] = new Uint8Array(readFileSync(full));
    }
  };
  walk(FIXTURE);
  out["Export-5f1c2a/Team Wiki 0a1b2c3d4e5f60718293a4b5c6d7e8f9/Onboarding 11112222333344445555666677778888/diagram.png"] = PNG;
  return out;
}

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function importZip(zip: Uint8Array): Promise<Envelope["data"]> {
  const res = await route(
    new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/imports?source=notion`, {
      method: "POST",
      headers: {
        "x-actor-subject-id": OWNER.subjectId,
        "x-actor-subject-type": "user",
        "content-length": String(zip.byteLength),
        "x-file-name": "Export-5f1c2a.zip",
      },
      body: zip,
    }),
    world.env,
  );
  expect(res.status).toBe(202);
  const id = ((await res.json()) as Envelope).data.importJob.id as string;
  for (let i = 0; i < 200; i++) if ((await runImportStep(world.env, pageUuid(id) as Uuid)) === "finished") break;
  return (await world.call("GET", `/imports/${id}`)).body.data.importJob;
}

async function children(id: string): Promise<Array<{ id: string; title: string; kind: string }>> {
  return (await world.call("GET", `/pages?parent=${id}`)).body.data.pages;
}

async function assertImported(job: Envelope["data"]): Promise<void> {
  expect(job.state).toBe("done");
  expect(job.errors).toEqual([]);
  const root = (await world.call("GET", `/pages/${job.rootPageId}`)).body.data.page;
  expect(root.title).toBe("Notion import");
  const [wiki] = await children(job.rootPageId);
  expect(wiki!.title).toBe("Team Wiki");
  const under = await children(wiki!.id);
  expect(under.map((p) => [p.title, p.kind]).sort()).toEqual([
    ["Onboarding", "page"],
    ["Tasks", "database"],
  ]);
  const tasks = under.find((p) => p.title === "Tasks")!;
  const onboarding = under.find((p) => p.title === "Onboarding")!;

  // The database: one property per column, typed by its values; four rows.
  const db = (await world.call("GET", `/databases/${tasks.id}`)).body.data.database;
  const props = Object.fromEntries(
    (db.properties as Array<{ id: string; name: string; type: string; config: { options?: Array<{ id: string; name: string }> } }>).map((p) => [p.name, p]),
  );
  expect(Object.fromEntries(Object.entries(props).map(([n, p]) => [n, p.type]))).toEqual({
    Status: "select",
    Estimate: "number",
    Due: "date",
    Done: "checkbox",
    Tags: "multi_select",
    Notes: "text",
  });
  const query = (await world.call("POST", `/databases/${tasks.id}/query`, { body: {} })).body.data;
  const rows = query.rows as Array<{ id: string; title: string; values: Record<string, unknown> }>;
  expect(rows.map((r) => r.title).sort()).toEqual(["Plan Q1", "Retro", "Ship release", "Write docs"]);
  const ship = rows.find((r) => r.title === "Ship release")!;
  const optionName = (prop: string, id: unknown) => props[prop]!.config.options!.find((o) => o.id === id)?.name;
  expect(optionName("Status", ship.values[props.Status!.id])).toBe("Done");
  expect(ship.values[props.Estimate!.id]).toBe(5);
  expect(ship.values[props.Due!.id]).toEqual({ start: "2026-12-01" });
  expect(ship.values[props.Done!.id]).toBe(true);
  expect((ship.values[props.Tags!.id] as string[]).map((id) => optionName("Tags", id))).toEqual(["release", "docs"]);
  expect(ship.values[props.Notes!.id]).toBe('Has a "quote", and a comma');
  const plan = rows.find((r) => r.title === "Plan Q1")!;
  expect(plan.values[props.Due!.id]).toEqual({ start: "2027-01-05", end: "2027-01-09" });

  // A row with a page of its own has its content, without Notion's title and property lines.
  const write = rows.find((r) => r.title === "Write docs")!;
  const writeBlocks = (await world.call("GET", `/pages/${write.id}/content`)).body.data.blocks;
  expect(JSON.stringify(writeBlocks)).toContain("three");
  expect(JSON.stringify(writeBlocks)).not.toContain("Status: In progress");
  expect(writeBlocks[0].type).toBe("paragraph");

  // Links between pages, to a row and to the database, and the image.
  const wikiBlocks = JSON.stringify((await world.call("GET", `/pages/${wiki!.id}/content`)).body.data.blocks);
  expect(wikiBlocks).toContain(`"pageId":"${onboarding.id}"`);
  expect(wikiBlocks).toContain(`"pageId":"${tasks.id}"`);
  expect(wikiBlocks).not.toContain('"text":"Team Wiki"');
  const onboardingBlocks = (await world.call("GET", `/pages/${onboarding.id}/content`)).body.data.blocks;
  expect(JSON.stringify(onboardingBlocks)).toContain(`"pageId":"${write.id}"`);
  expect(onboardingBlocks.find((b: { type: string }) => b.type === "image").props.url).toMatch(/^keeper:\/\/file\/file_/);
}

describe("a Notion export", () => {
  it("imports with its tree, images, links and a database typed from its CSV", async () => {
    const job = await importZip(zipSync(fixtureFiles()));
    await assertImported(job);
  });

  it("reads part zips nested one level deep, and deletes them after", async () => {
    const files = Object.entries(fixtureFiles());
    const part1 = zipSync(Object.fromEntries(files.slice(0, 3)));
    const part2 = zipSync(Object.fromEntries(files.slice(3)));
    const outer = zipSync({ "Export-5f1c2a-Part-1.zip": part1, "Export-5f1c2a-Part-2.zip": part2 });
    const job = await importZip(outer);
    await assertImported(job);
    expect([...world.files.objects.keys()].some((k) => k.startsWith("imports/"))).toBe(false);
  });

  it("does not open a zip nested two levels deep", async () => {
    const inner = zipSync({ "deep.zip": zipSync({ "Secret 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md": strToU8("# Secret\n\nhidden") }) });
    const job = await importZip(zipSync({ "Part-1.zip": inner, "Page 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md": strToU8("# Page\n\nhi") }));
    expect(job.state).toBe("done");
    const titles = (await children(job.rootPageId)).map((p) => p.title);
    expect(titles).toEqual(["Page"]);
  });
});

describe("hostile Notion exports (KR-5 review)", () => {
  const csv = (rows: number) => `Name,Status\n${Array.from({ length: rows }, (_, i) => `Row ${i},${i % 2 ? "A" : "B"}`).join("\n")}\n`;

  it("fails an export whose databases plan more rows than an import may hold", async () => {
    const files: Record<string, Uint8Array> = {};
    for (let d = 0; d < 3; d++) files[`DB${d} 0a1b2c3d4e5f60718293a4b5c6d7e8f${d}_all.csv`] = strToU8(csv(4_000));
    const job = await importZip(zipSync(files));
    expect(job.state).toBe("failed");
    expect(job.errors[0].reason).toContain("more than 10000");
    expect(world.database.count("kp_import_items")).toBe(0);
  });

  it("fails an export whose CSVs add up past the limit, before parsing them", async () => {
    const big = strToU8(`Name\n${"x".repeat(900 * 1024)}\n`);
    const files: Record<string, Uint8Array> = {};
    for (let d = 0; d < 20; d++) files[`DB${d} 0a1b2c3d4e5f60718293a4b5c6d7e8f${d % 10}${d}.csv`] = big;
    const job = await importZip(zipSync(files));
    expect(job.state).toBe("failed");
    expect(job.errors[0].reason).toContain("MB of CSV");
  });

  it("skips a hidden part and a part that is not a zip as error lines, and deletes every part", async () => {
    const page = zipSync({ "Page 0a1b2c3d4e5f60718293a4b5c6d7e8f9.md": strToU8("# Page\n\nhi") });
    const job = await importZip(
      zipSync({ "Part-1.zip": page, "__MACOSX/._Part-1.zip": strToU8("apple double"), "Part-2.zip": strToU8("not a zip, just text, long enough") }),
    );
    expect(job.state).toBe("done");
    expect(job.errors).toEqual([{ path: "Part-2.zip", reason: "Skipped: The file is not a zip archive" }]);
    expect((await children(job.rootPageId)).map((p) => p.title)).toEqual(["Page"]);
    expect([...world.files.objects.keys()].some((k) => k.startsWith("imports/"))).toBe(false);
  });

  it("stops a part zip that inflates past the size it declares", async () => {
    const inner = new Uint8Array(3 * 1024 * 1024);
    const outer = zipSync({ "Part-1.zip": inner });
    const view = new DataView(outer.buffer, outer.byteOffset);
    for (let i = outer.byteLength - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 4096, true);
        break;
      }
    }
    const job = await importZip(outer);
    expect(job.state).toBe("failed");
    expect(job.errors[0].reason).toMatch(/inflates past its declared size|damaged/);
    expect([...world.files.objects.keys()].some((k) => k.startsWith("imports/"))).toBe(false);
  });

  it("puts a page found in a database's folder beside the database, never inside it", async () => {
    const job = await importZip(
      zipSync({
        "Tasks 0a1b2c3d4e5f60718293a4b5c6d7e8f9.csv": strToU8("Name\nOne\n"),
        "Tasks 0a1b2c3d4e5f60718293a4b5c6d7e8f9/Notes/Stray 11112222333344445555666677778888.md": strToU8("# Stray\n\nx"),
      }),
    );
    expect(job.state).toBe("done");
    const top = await children(job.rootPageId);
    expect(top.map((p) => [p.title, p.kind]).sort()).toEqual([
      ["Notes", "page"],
      ["Tasks", "database"],
    ]);
  });

  it("keeps column names unique within 100 characters, and writes every column's values", async () => {
    const long = "C".repeat(120);
    const job = await importZip(
      zipSync({ "T 0a1b2c3d4e5f60718293a4b5c6d7e8f9.csv": strToU8(`Name,${long},${long},${long}\nOne,1,2,3\nTwo,1,2,3\n`) }),
    );
    expect(job.state).toBe("done");
    const [db] = await children(job.rootPageId);
    const database = (await world.call("GET", `/databases/${db!.id}`)).body.data.database;
    const names = (database.properties as Array<{ name: string }>).map((p) => p.name);
    expect(names).toHaveLength(3);
    expect(new Set(names).size).toBe(3);
    expect(names.every((n) => n.length <= 100)).toBe(true);
    const rows = (await world.call("POST", `/databases/${db!.id}/query`, { body: {} })).body.data.rows;
    expect(Object.keys(rows[0].values)).toHaveLength(3);
  });
});

describe("Notion's names and CSV columns", () => {
  it("strips Notion's 32-hex ids from names", () => {
    expect(notionTitle("Team Wiki 0a1b2c3d4e5f60718293a4b5c6d7e8f9")).toBe("Team Wiki");
    expect(notionTitle("Plain name")).toBe("Plain name");
  });

  it("parses quoted cells, doubled quotes, newlines in cells and a BOM", () => {
    expect(parseCsv('\ufeffa,b\r\n"x, y","say ""hi""\nthere"\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
    ]);
  });

  it("infers each column's type from the committed fixture's values", () => {
    const text = readFileSync(
      join(FIXTURE, "Export-5f1c2a/Team Wiki 0a1b2c3d4e5f60718293a4b5c6d7e8f9/Tasks aaaabbbbccccddddeeeeffff00001111_all.csv"),
      "utf8",
    );
    const [header, ...rows] = parseCsv(text);
    const types = header!.map((name, i) => inferColumn(name, rows.map((r) => r[i] ?? "")).type);
    expect(types).toEqual(["text", "select", "number", "date", "checkbox", "multi_select", "text"]);
    expect(inferColumn("x", ["1,234", "-2.5", "10%"]).type).toBe("number");
    expect(inferColumn("x", ["a", "b", "c"]).type).toBe("text");
    expect(inferColumn("x", Array.from({ length: 60 }, (_, i) => `v${i % 55}`)).type).toBe("text");
    expect(inferColumn("x", ["=HYPERLINK(\"http://evil\")", "=1+1"]).type).toBe("text");
  });

  it("reads Notion's and ISO dates, with times and ranges, and refuses nonsense", () => {
    expect(parseDateCell("December 10, 2026")).toEqual({ start: "2026-12-10" });
    expect(parseDateCell("December 10, 2026 3:05 PM")).toEqual({ start: "2026-12-10T15:05:00Z", time: true });
    expect(parseDateCell("2026-02-30")).toBeNull();
    expect(parseDateCell("Smarch 3, 2026")).toBeNull();
    expect(cellValue({ name: "d", type: "checkbox", options: [] }, "yes")).toBe(true);
    expect(cellValue({ name: "m", type: "multi_select", options: [] }, "a, b, a")).toEqual(["a", "b"]);
  });
});
