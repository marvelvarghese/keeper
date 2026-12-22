// One step of an import (KR-4, design §3).
//
// The ImportJob Durable Object calls `runImportStep` from its alarm until it
// answers "finished". A step does at most `maxEntries` entries or runs for at
// most `budgetMs`, writes its progress to D1, and returns. Everything it
// writes is keyed so that doing it twice is doing it once:
//   • a page's id and a file's id are derived from the job and the entry's
//     path, so a create that already happened is found, not repeated;
//   • a page's content is written as its first update only while it has no
//     document, and its blocks carry ids derived the same way, so a fill that
//     happened before a crash is recognised by its first block.
// A crash or a deploy at any point therefore resumes from kp_import_items.
//
// The import writes nothing special: pages through the repository's
// createPage, files through createFile and the R2 store, content through
// mergeUpdate (or appendBlocks), as the importing member. Unknown or broken
// entries become error lines; only the zip itself, or losing access, fails the
// job.

import type { KeeperEventType } from "@saas/contracts/keeper-events";
import {
  IMPORT_CSV_TOTAL_MAX_BYTES,
  IMPORT_ENTRIES_MAX,
  IMPORT_IMAGE_MAX_BYTES,
  IMPORT_INFLATED_TOTAL_MAX_BYTES,
  IMPORT_ZIP_MAX_BYTES,
  IMPORT_LINKS_MAX,
  IMPORT_STALE_MS,
  IMPORT_TEXT_ENTRY_MAX_BYTES,
  type ImportErrorLine,
} from "@saas/contracts/imports";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import { hexToUuid, type Uuid } from "@saas/db/ids";
import { createPagesRepository, type PagesRepository } from "@saas/db/pages";
import { checkValue, createDatabasesRepository, type DbProperty, type NewProperty, type ValueWrite } from "@saas/db/databases";
import { OPTION_COLORS } from "@saas/contracts/databases";
import type { PageBlockInput } from "@saas/contracts/pages";
import { isAllowed, requireBindings, type ActorContext, type PageRouteEnv } from "../authz.js";
import { appendBlocks, buildAppendBlocksUpdate, ensureSeeded, loadDoc, mergeUpdate, readBlocks, type MergeActor } from "../doc/merge.js";
import type { Env } from "../env.js";
import type { FileStore } from "../files/store.js";
import { filePublicId, generateRequestId, newOptionId, orgPublicId, pagePublicId, propertyPublicId } from "../ids.js";
import { cellValue, type InferredColumn } from "./csv.js";
import { keyAfter } from "../positions.js";
import { isHiddenFromWorkspace, resolveFileStore } from "../handlers/shared.js";
import { classifyHref, collectHrefs, decodeText, parseMarkdownBounded, rewriteBlocks, splitFrontMatter, stripNotionPreamble, type LinkTarget } from "./content.js";
import { cleanTitle, csvEntries, extensionOf, FILE_MIMES, IMAGE_MIMES, IMPORT_TITLE_MAX, planImport } from "./plan.js";
import { createImportStore, importJobPublicId, type ImportItemRow, type ImportJobRow, type ImportStore } from "./store.js";
import { extractEntry, normalizeEntryPath, readCentralDirectory, readEntry, ZipError, type RangeReader, type ZipEntry } from "./zip.js";
import { githubMode } from "../github/links.js";
import { wakeScheduler } from "../scheduler.js";

export interface StepOptions {
  /** Entries per step (25, design §3). */
  maxEntries?: number;
  /** Wall time per step (20 s, design §3). */
  budgetMs?: number;
  now?: () => Date;
}

export type StepResult = "more" | "finished";

/** Steps in a row that may throw before the job fails. */
const MAX_FAILURES = 5;

class JobFailure extends Error {}

export async function runImportStep(env: Env, jobId: Uuid, options: StepOptions = {}): Promise<StepResult> {
  if (!env.PLATFORM_DB) return "more";
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const now = options.now ?? (() => new Date());
  const store = createImportStore(executor);
  try {
    const job = await store.getJob(jobId);
    if (!job) return "finished";
    if (job.state !== "queued" && job.state !== "running") {
      await dropZip(env, job);
      return "finished";
    }
    // A step is counted before it runs and uncounted when it returns, so
    // one that dies with its isolate (memory, CPU) still counts against the job.
    if (job.failures >= MAX_FAILURES) {
      await failJob(env, executor, store, job, "The import stopped after repeated errors", now);
      return "finished";
    }
    await store.beginStep(job.id, now());
    try {
      const result = await step(env, executor, store, job, options, now);
      await store.updateJob(job.id, { failures: 0 }, now(), false);
      return result;
    } catch (err) {
      if (err instanceof JobFailure || err instanceof ZipError) {
        await failJob(env, executor, store, job, err.message, now);
        return "finished";
      }
      if (job.failures + 1 >= MAX_FAILURES) {
        await failJob(env, executor, store, job, "The import stopped after repeated errors", now);
        return "finished";
      }
      return "more";
    }
  } finally {
    await executor.dispose();
  }
}

async function step(
  env: Env,
  executor: SqlExecutor,
  store: ImportStore,
  job: ImportJobRow,
  options: StepOptions,
  now: () => Date,
): Promise<StepResult> {
  const files = resolveFileStore(env);
  const bindings = requireBindings(env, "req_import");
  if (!files || bindings instanceof Response) throw new Error("bindings missing");

  if (job.state === "queued") await store.updateJob(job.id, { state: "running" }, now());

  // The importing member must still be able to add pages where this goes.
  const actor: ActorContext = { subjectId: job.createdBy, subjectType: "user" };
  const target = job.rootPageId ?? job.parentId;
  const requestId = generateRequestId();
  if (!(await isAllowed(bindings, actor, job.orgId, "page.create", requestId, target ?? undefined))) {
    throw new JobFailure("You can no longer add pages there");
  }

  const repo = createPagesRepository(executor);
  const ctx: StepContext = {
    bindings,
    linkTargets: null,
    env,
    executor,
    store,
    repo,
    files,
    job,
    read: rangeReader(files, job.zipKey),
    maxEntries: options.maxEntries ?? 25,
    deadline: Date.now() + (options.budgetMs ?? 20_000),
    now,
    actor: { subjectId: job.createdBy, subjectType: "user" },
  };

  switch (job.phase) {
    case "plan":
      await planStep(ctx);
      return "more";
    case "create":
      return (await createStep(ctx)) ? "more" : advance(ctx, "images");
    case "images":
      return (await imagesStep(ctx)) ? "more" : advance(ctx, "fill");
    case "fill":
      return (await fillStep(ctx)) ? "more" : advance(ctx, "finish");
    case "finish":
      if (await finishStep(ctx)) return "more";
      await completeJob(ctx);
      return "finished";
  }
}

interface StepContext {
  bindings: PageRouteEnv;
  /** Loaded once a step, on the first file that links anywhere. */
  linkTargets: Map<string, { kind: string; pageId: Uuid | null; fileId: Uuid | null }> | null;
  env: Env;
  executor: SqlExecutor;
  store: ImportStore;
  repo: PagesRepository;
  files: FileStore;
  job: ImportJobRow;
  read: RangeReader;
  maxEntries: number;
  deadline: number;
  now: () => Date;
  actor: MergeActor;
}

async function advance(ctx: StepContext, phase: ImportJobRow["phase"]): Promise<StepResult> {
  await ctx.store.updateJob(ctx.job.id, { phase }, ctx.now());
  return "more";
}

/** The member may still edit this page (a restriction may have been added since the import began). */
async function mayEdit(ctx: StepContext, pageId: Uuid): Promise<boolean> {
  return isAllowed(ctx.bindings, { subjectId: ctx.job.createdBy, subjectType: "user" }, ctx.job.orgId, "page.update", generateRequestId(), pageId);
}

/** The reader of the zip an item's bytes are in. */
function readerFor(ctx: StepContext, item: ImportItemRow): RangeReader {
  return item.archive ? rangeReader(ctx.files, item.archive) : ctx.read;
}

function rangeReader(files: FileStore, key: string): RangeReader {
  return async (offset, length) => {
    const object = await files.get(key, { offset, length });
    if (!object) throw new JobFailure("The uploaded zip is gone");
    return new Uint8Array(await new Response(object.body).arrayBuffer());
  };
}

// ── Ids ──────────────────────────────────────────────────────

async function digestHex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A v4-shaped UUID that is the same every time for the same job, entry and purpose. */
async function derivedUuid(jobId: Uuid, purpose: string, path: string): Promise<Uuid> {
  const hex = (await digestHex(`${jobId}\u0000${purpose}\u0000${path}`)).slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = "89ab"[parseInt(hex[16]!, 16) & 3]!;
  return hexToUuid(hex.join("")) as Uuid;
}

// ── plan: the zip's directory into kp_import_items ───────────

/** Part zips one export may nest (Notion's `…-Part-1.zip`, …), read one level deep. */
const PARTS_MAX = 20;
/** CSVs one Notion export may hold. */
const CSV_FILES_MAX = 100;

/** Plans the import; false when it ran out of time extracting part zips and must be called again. */
async function planStep(ctx: StepContext): Promise<boolean> {
  const outer = await readCentralDirectory(ctx.read, ctx.job.zipSize, IMPORT_ENTRIES_MAX);
  let entries: ZipEntry[] = outer;
  const partErrors: ImportErrorLine[] = [];

  // KR-5: a Notion export can nest its content in part zips. Each is copied
  // out to its own object (streamed, under its declared size) and read like
  // the upload; deeper zips are not opened.
  if (ctx.job.source === "notion") {
    const parts = outer
      .filter((e) => {
        const path = e.isDirectory ? null : normalizeEntryPath(e.rawName);
        // Not `__MACOSX/._…zip` and other hidden files: AppleDouble, not zips.
        return path !== null && /\.zip$/i.test(path) && !path.startsWith("__MACOSX/") && !path.split("/").some((seg) => seg.startsWith("."));
      })
      .sort((a, b) => (a.rawName < b.rawName ? -1 : 1));
    if (parts.length > PARTS_MAX) throw new JobFailure(`The export holds more than ${PARTS_MAX} part zips`);
    let inflated = 0;
    for (const [n, part] of parts.entries()) {
      inflated += part.usize;
      if (inflated > IMPORT_INFLATED_TOTAL_MAX_BYTES) throw new JobFailure("The export's parts are too large");
      const key = partKey(ctx.job, n + 1);
      const there = await ctx.files.get(key, { offset: 0, length: 1 });
      if (!there) {
        if (Date.now() > ctx.deadline) return false;
        try {
          await extractEntry(ctx.files, ctx.job.zipKey, part, key, IMPORT_ZIP_MAX_BYTES);
        } catch (err) {
          if (err instanceof ZipError) throw new JobFailure(`${part.rawName.slice(0, 200)}: ${err.message}`);
          throw err;
        }
      }
      let inner: ZipEntry[];
      try {
        inner = await readCentralDirectory(rangeReader(ctx.files, key), part.usize, IMPORT_ENTRIES_MAX);
      } catch (err) {
        if (!(err instanceof ZipError)) throw err;
        // Not a zip after all: an error line, not a failed import.
        await ctx.files.delete([key]).catch(() => undefined);
        partErrors.push({ path: part.rawName.slice(0, 200), reason: `Skipped: ${err.message}` });
        continue;
      }
      entries = [...entries, ...inner.map((e) => ({ ...e, archive: key }))];
      if (entries.length > IMPORT_ENTRIES_MAX) throw new JobFailure(`The export has more than ${IMPORT_ENTRIES_MAX} entries`);
    }
  }

  const csv = new Map<string, string>();
  if (ctx.job.source === "notion") {
    const wanted = csvEntries(entries);
    if (wanted.size > CSV_FILES_MAX) throw new JobFailure(`The export holds more than ${CSV_FILES_MAX} database files`);
    let csvBytes = 0;
    for (const entry of wanted.values()) csvBytes += entry.usize;
    if (csvBytes > IMPORT_CSV_TOTAL_MAX_BYTES) {
      throw new JobFailure(`The export's databases add up to more than ${IMPORT_CSV_TOTAL_MAX_BYTES / (1024 * 1024)} MB of CSV`);
    }
    for (const [path, entry] of wanted) {
      const reader = entry.archive ? rangeReader(ctx.files, entry.archive) : ctx.read;
      try {
        csv.set(path, decodeText(await readEntry(reader, entry, IMPORT_TEXT_ENTRY_MAX_BYTES)));
      } catch (err) {
        if (!(err instanceof ZipError)) throw err;
      }
    }
  }

  const plan = planImport(entries, ctx.job.source, ctx.job.fileName, { csv });
  if (plan.items.length === 0) throw new JobFailure("The zip holds no Markdown files or images");
  await ctx.store.insertItems(ctx.job.id, plan.items);
  // The root page is made in the same phase as the rest; its title rides on
  // the job as an item with the empty path.
  await ctx.store.insertItems(ctx.job.id, [
    {
      path: "",
      kind: "folder",
      parentPath: null,
      depth: 0,
      title: plan.rootTitle,
      zipOffset: null,
      csize: null,
      usize: null,
      method: null,
      crc: null,
      flags: null,
    },
  ]);
  await ctx.store.updateJob(
    ctx.job.id,
    { phase: "create", total: plan.items.length, addErrors: [...partErrors, ...plan.errors] },
    ctx.now(),
  );
  return true;
}

// ── create: every page, parents first, no content yet ────────

async function createPage(
  ctx: StepContext,
  item: ImportItemRow,
  parentId: Uuid | null,
  kind: "page" | "database" | "row" = "page",
): Promise<Uuid | "parent_gone"> {
  const id = await derivedUuid(ctx.job.id, "page", item.path);
  const existing = await ctx.repo.getPage(ctx.job.orgId, id);
  if (existing.ok) return id;
  for (let attempt = 0; attempt < 8; attempt++) {
    const last = await ctx.repo.lastChildPosition(ctx.job.orgId, parentId);
    if (!last.ok) throw new Error("position");
    const created = await ctx.repo.createPage({
      id,
      orgId: ctx.job.orgId,
      parentId,
      kind,
      title: item.title.slice(0, IMPORT_TITLE_MAX),
      icon: null,
      position: keyAfter(last.value),
      actor: ctx.job.createdBy,
      createdAt: ctx.now(),
      ...(kind === "row" ? { databaseId: parentId } : {}),
    });
    if (created.ok) return id;
    if (created.error.kind === "conflict" && created.error.entity === "position") continue;
    if (created.error.kind === "conflict" && created.error.entity === "page") return id;
    if (created.error.kind === "conflict") return "parent_gone";
    throw new Error("create page");
  }
  throw new Error("position");
}

async function createStep(ctx: StepContext): Promise<boolean> {
  const { store, job } = ctx;
  let rootPageId = job.rootPageId;
  if (!rootPageId) {
    const roots = await store.itemsByPath(job.id, [""]);
    const root = roots.get("");
    if (!root) throw new JobFailure("The import's plan is missing");
    const made = await createPage(ctx, root, job.parentId);
    if (made === "parent_gone") throw new JobFailure("The page to import into was removed");
    rootPageId = made;
    await store.setItem(job.id, "", { state: "created", pageId: made });
    await store.updateJob(job.id, { rootPageId: made }, ctx.now());
  }

  const items = await store.pendingItems(job.id, ["folder", "page", "database", "row"], "pending", ctx.maxEntries);
  if (items.length === 0) return false;
  const parents = await store.itemsByPath(
    job.id,
    items.map((i) => i.parentPath).filter((p): p is string => p !== null),
  );
  // Parents come first (depth order), often earlier in this same step.
  const madeHere = new Map<string, Uuid>();
  for (const item of items) {
    if (Date.now() > ctx.deadline) break;
    const parentPage =
      item.parentPath === null
        ? rootPageId
        : (madeHere.get(item.parentPath) ?? parents.get(item.parentPath)?.pageId ?? rootPageId);
    const fail = async (reason: string) => {
      await store.setItem(job.id, item.path, { state: "failed" });
      await store.updateJob(job.id, { addDone: 1, addErrors: [{ path: item.path, reason }] }, ctx.now());
    };
    // A row goes only into the database made for its CSV.
    const databasePage =
      item.kind === "row" && item.parentPath !== null
        ? (madeHere.get(item.parentPath) ?? (parents.get(item.parentPath)?.kind === "database" ? parents.get(item.parentPath)?.pageId : null))
        : null;
    if (item.kind === "row" && !databasePage) {
      await fail("Not imported: its database could not be made");
      continue;
    }
    const kind = item.kind === "database" ? "database" : item.kind === "row" ? "row" : "page";
    const made = await createPage(ctx, item, item.kind === "row" ? databasePage! : parentPage, kind);
    if (made === "parent_gone") {
      await fail("Not imported: the page above it was removed");
      continue;
    }
    if (item.kind === "database" && !(await ensureDatabase(ctx, made, item))) {
      await fail("Not imported: the database could not be made");
      continue;
    }
    if (item.kind === "row" && item.data) await writeRowValues(ctx, databasePage!, made, item);
    // A folder or a database is finished once it exists, a row without a
    // page of its own once it has its values; a page once it has its content.
    const finished = item.kind === "folder" || item.kind === "database" || (item.kind === "row" && item.zipOffset === null);
    await store.setItem(job.id, item.path, { state: finished && item.kind === "row" ? "filled" : "created", pageId: made });
    madeHere.set(item.path, made);
    if (finished) await store.updateJob(job.id, { addDone: 1 }, ctx.now());
  }
  return true;
}

// ── KR-5: databases from Notion's CSVs ───────────────────────

interface DatabaseData {
  columns: InferredColumn[];
  titleIndex: number;
}

const OPTION_PALETTE = OPTION_COLORS.filter((c) => c !== "default");

/** The database's row, properties and Table view, once: a database already there is left as it is. */
async function ensureDatabase(ctx: StepContext, pageId: Uuid, item: ImportItemRow): Promise<boolean> {
  const dbs = createDatabasesRepository(ctx.executor);
  const existing = await dbs.getDatabase(ctx.job.orgId, pageId);
  if (existing.ok) return true;
  if (existing.error.kind !== "not_found") throw new Error("database");
  let data: DatabaseData;
  try {
    data = JSON.parse(item.data ?? "") as DatabaseData;
  } catch {
    return false;
  }
  let position: string | null = null;
  const properties: NewProperty[] = [];
  data.columns.forEach((column, i) => {
    if (i === data.titleIndex) return;
    position = keyAfter(position);
    properties.push({
      id: crypto.randomUUID(),
      name: column.name,
      type: column.type,
      config:
        column.type === "select" || column.type === "multi_select"
          ? { options: column.options.map((name, n) => ({ id: newOptionId(), name, color: OPTION_PALETTE[n % OPTION_PALETTE.length]! })) }
          : {},
      position,
    });
  });
  const created = await dbs.createDatabase(ctx.job.orgId, pageId, {
    inline: false,
    now: ctx.now(),
    properties,
    views: [
      {
        id: crypto.randomUUID(),
        name: "Table",
        type: "table",
        config: { visible: ["title", ...properties.map((p) => propertyPublicId(p.id))] },
        position: keyAfter(null),
      },
    ],
  });
  if (created.ok) return true;
  // Made by a step that died after it: there now.
  return (await dbs.getDatabase(ctx.job.orgId, pageId)).ok;
}

const propertyCache = new WeakMap<StepContext, Map<string, DbProperty[]>>();

/** A CSV row's cells as the row's values: option names become the options' ids; what does not fit its property is left empty. */
async function writeRowValues(ctx: StepContext, databaseId: Uuid, rowId: Uuid, item: ImportItemRow): Promise<void> {
  let cells: string[];
  let data: DatabaseData;
  try {
    cells = (JSON.parse(item.data ?? "") as { cells: string[] }).cells;
    const dbItem = item.parentPath ? (await ctx.store.itemsByPath(ctx.job.id, [item.parentPath])).get(item.parentPath) : undefined;
    data = JSON.parse(dbItem?.data ?? "") as DatabaseData;
  } catch {
    return;
  }
  const cache = propertyCache.get(ctx) ?? new Map<string, DbProperty[]>();
  propertyCache.set(ctx, cache);
  const dbs = createDatabasesRepository(ctx.executor);
  let properties = cache.get(databaseId);
  if (!properties) {
    const listed = await dbs.listProperties(ctx.job.orgId, databaseId);
    if (!listed.ok) throw new Error("properties");
    properties = listed.value;
    cache.set(databaseId, properties);
  }
  const byName = new Map(properties.map((p) => [p.name, p]));
  const writes: ValueWrite[] = [];
  data.columns.forEach((column, i) => {
    if (i === data.titleIndex) return;
    const property = byName.get(column.name);
    const raw = cellValue(column, cells[i] ?? "");
    if (!property || raw === null) return;
    const optionId = (name: string) => property.config.options?.find((o) => o.name === name)?.id;
    const value =
      property.type === "select"
        ? optionId(String(raw))
        : property.type === "multi_select"
          ? (raw as string[]).map(optionId).filter((id): id is string => id !== undefined)
          : raw;
    if (value === undefined) return;
    const checked = checkValue(property.type, property.config, value);
    if (checked.ok) writes.push({ property, value: checked.value });
  });
  // KU-7: imported pull requests are looked up when it is done, and set nothing off.
  const importer = { subjectId: ctx.job.createdBy, subjectType: "user" };
  const github = await githubMode(ctx.env, ctx.bindings, importer, ctx.job.orgId, generateRequestId(), writes, "quiet");
  const written = await dbs.writeValues(ctx.job.orgId, databaseId, rowId, writes, github);
  if (!written.ok) throw new Error("values");
}

// ── images: each image into R2 and kp_files ──────────────────

const SIGNATURES: Record<string, (b: Uint8Array) => boolean> = {
  "image/png": (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/gif": (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38,
  "image/webp": (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  // ISO-BMFF "ftyp" with the brand avif or avis (not any MP4 or HEIC).
  "image/avif": (b) =>
    b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 &&
    b[8] === 0x61 && b[9] === 0x76 && b[10] === 0x69 && (b[11] === 0x66 || b[11] === 0x73),
};

async function imagesStep(ctx: StepContext): Promise<boolean> {
  const { store, job } = ctx;
  const items = await store.pendingItems(job.id, ["image", "file"], "pending", ctx.maxEntries);
  if (items.length === 0) return false;
  const owners = await store.itemsByPath(
    job.id,
    items.map((i) => i.parentPath).filter((p): p is string => p !== null),
  );
  for (const item of items) {
    if (Date.now() > ctx.deadline) break;
    const fail = async (reason: string) => {
      await store.setItem(job.id, item.path, { state: "failed" });
      await store.updateJob(job.id, { addDone: 1, addErrors: [{ path: item.path, reason }] }, ctx.now());
    };
    const mime = item.kind === "file" ? FILE_MIMES[extensionOf(item.path)] : IMAGE_MIMES[extensionOf(item.path)];
    if (!mime) {
      await fail("Not imported: not an image type Keeper keeps");
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readEntry(readerFor(ctx, item), itemEntry(item), IMPORT_IMAGE_MAX_BYTES);
    } catch (err) {
      if (err instanceof ZipError) {
        await fail(`Not imported: ${err.message}`);
        continue;
      }
      throw err;
    }
    if (item.kind === "image" && !SIGNATURES[mime]!(bytes)) {
      await fail("Not imported: the file is not the image its name says");
      continue;
    }
    const pageId = (item.parentPath === null ? null : owners.get(item.parentPath)?.pageId) ?? job.rootPageId;
    if (!pageId) throw new Error("no page for the image");
    if (!(await mayEdit(ctx, pageId))) {
      await fail("Not imported: you can no longer edit the page it belongs to");
      continue;
    }
    const fileId = await derivedUuid(job.id, "file", item.path);
    const existing = await ctx.repo.getFile(job.orgId, fileId);
    if (!existing.ok) {
      const r2Key = `files/${job.orgId}/${fileId}`;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
      await ctx.files.put(r2Key, body, bytes.length, mime);
      const created = await ctx.repo.createFile({
        id: fileId,
        orgId: job.orgId,
        pageId,
        r2Key,
        name: item.title.slice(0, 255),
        mime,
        size: bytes.length,
        kind: item.kind === "image" ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file",
        actor: job.createdBy,
        createdAt: ctx.now(),
      });
      if (!created.ok) {
        await ctx.files.delete([r2Key]).catch(() => undefined);
        if (created.error.kind === "conflict") {
          await fail("Not imported: its page was removed");
          continue;
        }
        throw new Error("create file");
      }
    }
    await store.setItem(job.id, item.path, { state: "created", fileId });
    await store.updateJob(job.id, { addDone: 1 }, ctx.now());
  }
  return true;
}

function itemEntry(item: ImportItemRow) {
  return {
    method: item.method ?? 0,
    flags: item.flags ?? 0,
    crc: item.crc ?? 0,
    csize: item.csize ?? 0,
    usize: item.usize ?? 0,
    offset: item.zipOffset ?? 0,
  };
}

// ── fill: each Markdown file into its page ───────────────────

async function fillStep(ctx: StepContext): Promise<boolean> {
  const { store, job } = ctx;
  const items = await store.pendingItems(job.id, ["page", "row"], "created", ctx.maxEntries);
  if (items.length === 0) return false;
  for (const item of items) {
    if (Date.now() > ctx.deadline) break;
    const reason = await fillPage(ctx, item);
    await store.setItem(job.id, item.path, { state: reason === null ? "filled" : "failed" });
    await store.updateJob(
      job.id,
      { addDone: 1, ...(reason !== null ? { addErrors: [{ path: item.path, reason }] } : {}) },
      ctx.now(),
    );
  }
  return true;
}

/** Null when the page has its content, else the error line's reason. */
async function fillPage(ctx: StepContext, item: ImportItemRow): Promise<string | null> {
  const { job } = ctx;
  if (!item.pageId) return "Not imported: its page could not be made";
  if (!(await mayEdit(ctx, item.pageId))) return "Content not imported: you can no longer edit its page";
  let text: string;
  try {
    text = decodeText(await readEntry(readerFor(ctx, item), itemEntry(item), IMPORT_TEXT_ENTRY_MAX_BYTES));
  } catch (err) {
    if (err instanceof ZipError) return `Content not imported: ${err.message}`;
    throw err;
  }

  const { title: rawTitle, body } = splitFrontMatter(text);
  const title = rawTitle ? cleanTitle(rawTitle) : "";
  if (title) {
    await ctx.repo.updatePage(job.orgId, item.pageId, {
      title: title.slice(0, IMPORT_TITLE_MAX),
      actor: job.createdBy,
      updatedAt: ctx.now(),
    });
  }

  const idPrefix = (await digestHex(`${job.id}\u0000blocks\u0000${item.path}`)).slice(0, 20);
  let n = 0;
  const idGenerator = () => {
    const counter = (n++).toString(16).padStart(12, "0");
    return `${idPrefix.slice(0, 8)}-${idPrefix.slice(8, 12)}-4${idPrefix.slice(13, 16)}-8${idPrefix.slice(17, 20)}-${counter}`;
  };
  let blocks: MarkdownBlock[];
  try {
    blocks = parseMarkdownBounded(body, idGenerator);
  } catch {
    return "Content not imported: the Markdown could not be read";
  }
  if (job.source === "notion") {
    let columns: string[] = [];
    if (item.kind === "row" && item.parentPath) {
      const db = (await ctx.store.itemsByPath(job.id, [item.parentPath])).get(item.parentPath);
      try {
        columns = (JSON.parse(db?.data ?? "") as DatabaseData).columns.map((c) => c.name);
      } catch {
        columns = [];
      }
    }
    blocks = stripNotionPreamble(blocks, title || item.title, columns);
  }
  if (blocks.length === 0) return null;

  const targets = await resolveTargets(ctx, item.path, collectHrefs(blocks).slice(0, IMPORT_LINKS_MAX));
  const rewritten = rewriteBlocks(blocks, (href) => targets.get(href) ?? null) as PageBlockInput[];
  const firstId = rewritten[0]?.id;
  if (rewritten.length === 0 || !firstId) return null;

  const loaded = await loadDoc(ctx.executor, { orgId: job.orgId, pageId: item.pageId });
  if (!loaded.ok) return loaded.error === "not_found" ? "Not imported: its page was removed" : failInternal();
  if (loaded.value.trashed) return "Not imported: its page is in the trash";
  if (loaded.value.seq === 0) {
    // The page's first update makes its root (design §0): no seed under it.
    const update = await buildAppendBlocksUpdate(null, rewritten);
    const merged = await mergeUpdate(
      ctx.executor,
      { orgId: job.orgId, pageId: item.pageId, update, actor: ctx.actor },
      { expectedSeq: 0 },
    );
    if (merged.ok) return null;
    if (merged.error === "doc_too_large") return "Content not imported: the page would be larger than a page can be";
    if (merged.error !== "conflict") return merged.error === "internal" ? failInternal() : "Content not imported: the page could not be written";
  }
  // Written already (a step that crashed after its merge), or someone opened
  // the page meanwhile and it was seeded: append, unless it is there.
  const present = await readBlocks(ctx.executor, { orgId: job.orgId, pageId: item.pageId });
  if (!present.ok) return failInternal();
  if (present.value.blocks.some((b) => b.id === firstId)) return null;
  const appended = await appendBlocks(ctx.executor, { orgId: job.orgId, pageId: item.pageId, blocks: rewritten, actor: ctx.actor });
  if (appended.ok) return null;
  if (appended.error === "doc_too_large") return "Content not imported: the page would be larger than a page can be";
  if (appended.error === "internal" || appended.error === "conflict") return failInternal();
  return "Content not imported: the page could not be written";
}

/** A storage failure is not the file's fault: the step throws and is retried. */
function failInternal(): never {
  throw new Error("storage");
}

async function resolveTargets(ctx: StepContext, fromPath: string, hrefs: string[]): Promise<Map<string, LinkTarget>> {
  const out = new Map<string, LinkTarget>();
  if (hrefs.length === 0) return out;
  ctx.linkTargets ??= await ctx.store.linkTargets(ctx.job.id);
  for (const href of hrefs) {
    const classified = classifyHref(fromPath, href);
    if (!classified) continue;
    if ("external" in classified) {
      out.set(href, { kind: "external", href: classified.external });
      continue;
    }
    // A link to a folder names the folder's page.
    // A link to a Notion database names `DB.csv`; its item is `DB_all.csv` when there is one.
    const p = classified.path;
    const item =
      ctx.linkTargets.get(p) ??
      ctx.linkTargets.get(`${p}/`) ??
      (/\.csv$/i.test(p) ? (ctx.linkTargets.get(p.replace(/(_all)?\.csv$/i, "_all.csv")) ?? ctx.linkTargets.get(p.replace(/_all\.csv$/i, ".csv"))) : undefined);
    if (!item) continue;
    if ((item.kind === "page" || item.kind === "folder" || item.kind === "database" || item.kind === "row") && item.pageId) {
      out.set(href, { kind: "page", pageId: pagePublicId(item.pageId) });
    } else if ((item.kind === "image" || item.kind === "file") && item.fileId) {
      out.set(href, { kind: "file", fileId: filePublicId(item.fileId) });
    }
  }
  return out;
}

// ── finish: every page left without a document gets its seed ─

async function finishStep(ctx: StepContext): Promise<boolean> {
  const pages = await ctx.store.unseededPages(ctx.job.id, ctx.job.orgId, ctx.maxEntries);
  if (pages.length === 0) return false;
  for (const pageId of pages) {
    if (Date.now() > ctx.deadline) break;
    const seeded = await ensureSeeded(ctx.executor, { orgId: ctx.job.orgId, pageId, actor: ctx.actor });
    if (!seeded.ok && seeded.error !== "not_found" && seeded.error !== "page_in_trash") throw new Error("seed");
  }
  return true;
}

async function completeJob(ctx: StepContext): Promise<void> {
  const at = ctx.now();
  const updated = await ctx.store.updateJob(ctx.job.id, { state: "done", finishedAt: at.toISOString() }, at);
  if (!updated) {
    await dropZip(ctx.env, ctx.job);
    return;
  }
  await wakeScheduler(ctx.env, ctx.job.orgId);
  const job = (await ctx.store.getJob(ctx.job.id)) ?? ctx.job;
  await appendImportEvent(ctx.executor, job, "import.finished", `Imported "${job.fileName}"`, {
    state: "done",
    total: job.total,
    errorCount: job.errorCount,
  });
  await dropZip(ctx.env, job);
}

async function failJob(
  env: Env,
  executor: SqlExecutor,
  store: ImportStore,
  job: ImportJobRow,
  reason: string,
  now: () => Date,
): Promise<void> {
  const at = now();
  const errors: ImportErrorLine[] = [{ path: "", reason }];
  const updated = await store.updateJob(job.id, { state: "failed", finishedAt: at.toISOString(), addErrors: errors }, at);
  if (updated) {
    await appendImportEvent(executor, job, "import.finished", `Import of "${job.fileName}" failed`, {
      state: "failed",
      reason,
    }).catch(() => false);
  }
  await dropZip(env, job);
}

/** Deletes the upload and any part zips extracted from it. */
export async function dropZip(env: Env, job: Pick<ImportJobRow, "orgId" | "id" | "zipKey">): Promise<void> {
  const files = resolveFileStore(env);
  if (!files) return;
  // The upload, and every part zip it could have had, by name: a plan that
  // failed or was canceled part-way has recorded none of them.
  const keys = [job.zipKey, ...Array.from({ length: PARTS_MAX }, (_, n) => partKey(job, n + 1))];
  await files.delete(keys).catch(() => undefined);
}

function partKey(job: Pick<ImportJobRow, "orgId" | "id">, n: number): string {
  return `imports/${job.orgId}/${job.id}-part-${n}.zip`;
}

/**
 * The daily sweep (the trash purge's cron): a job queued or running that has
 * not moved for `IMPORT_STALE_MS` — its object gave up, or never started —
 * is failed and its zip deleted, so it holds no slot and no storage.
 */
export async function sweepStaleImports(env: Env, now: Date): Promise<number> {
  if (!env.PLATFORM_DB) return 0;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const store = createImportStore(executor);
  let swept = 0;
  try {
    const stale = await store.staleJobs(new Date(now.getTime() - IMPORT_STALE_MS), 100);
    for (const job of stale) {
      await failJob(env, executor, store, job, "The import stopped and did not resume", () => now);
      swept++;
    }
  } finally {
    await executor.dispose();
  }
  return swept;
}

export async function appendImportEvent(
  executor: SqlExecutor,
  job: ImportJobRow,
  type: Extract<KeeperEventType, `import.${string}`>,
  description: string,
  payload: Record<string, unknown>,
  requestId = generateRequestId(),
): Promise<boolean> {
  // An archive is named for what is in it: under a restricted page that stays there.
  const hidden = job.parentId !== null && (await isHiddenFromWorkspace(executor, job.orgId, job.parentId));
  const result = await createEventsRepository(executor).appendEventWithAudit({
    event: {
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "pages-worker",
      occurredAt: new Date(),
      actorType: "user",
      actorId: job.createdBy,
      orgId: job.orgId,
      subjectKind: "import",
      subjectId: job.id,
      subjectName: hidden ? "An import" : job.fileName,
      requestId,
      payload: {
        importId: importJobPublicId(job.id),
        orgId: orgPublicId(job.orgId),
        source: job.source,
        parentId: job.parentId ? pagePublicId(job.parentId) : null,
        fileName: hidden ? null : job.fileName,
        ...payload,
      },
    },
    audit: { id: crypto.randomUUID(), category: "pages", description: hidden ? `Into a page not everyone can open: ${type.replace(".", " ")}` : description },
  });
  return result.ok;
}
