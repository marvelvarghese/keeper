// From a zip's entries to the items an import makes (KR-4, design §3).
//
// Pure: no storage, no network. The runner stores what this returns in
// kp_import_items and works through it.
//
// A folder of Markdown: `.md` files are pages, folders are the pages their
// files go under, images are files on the page of their folder. A folder and
// a file of the same name side by side (`Notes/` and `Notes.md`, the way
// Notion exports a page with children) are one page: the file's content, the
// folder's children. A folder that holds no page (an `images/` folder, say)
// is no page: its images belong to the nearest page above it.

import {
  IMPORT_ENTRIES_MAX,
  IMPORT_IMAGE_MAX_BYTES,
  IMPORT_INFLATED_TOTAL_MAX_BYTES,
  IMPORT_TEXT_ENTRY_MAX_BYTES,
  type ImportErrorLine,
  type ImportSource,
} from "@saas/contracts/imports";
import { CsvError, inferColumn, parseCsv, titleColumn, type InferredColumn } from "./csv.js";
import { normalizeEntryPath, ZipError, type ZipEntry } from "./zip.js";

export type ItemKind = "page" | "folder" | "database" | "row" | "image" | "file" | "skip";

export interface PlannedItem {
  /** A page or file's path in the zip; a folder's ends with "/". */
  path: string;
  kind: ItemKind;
  /** The item whose page this one is made under (or, for an image, attached to); null = the root page. */
  parentPath: string | null;
  depth: number;
  title: string;
  zipOffset: number | null;
  csize: number | null;
  usize: number | null;
  method: number | null;
  crc: number | null;
  flags: number | null;
  /** The R2 key of the zip this entry is in; absent or null = the uploaded zip. */
  archive?: string | null;
  /** JSON the item carries beyond its bytes (KR-5: a row's cells, a database's columns). */
  data?: string | null;
}

export interface Plan {
  /** The root page's title: the single top folder's name, else the zip's name. */
  rootTitle: string;
  items: PlannedItem[];
  errors: ImportErrorLine[];
  /** Bytes every item will inflate to. */
  inflatedBytes: number;
}

const MARKDOWN_RE = /\.(md|markdown)$/i;
export const IMAGE_MIMES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};
/**
 * Attachments kept from an import (KR-6: what an export writes beside its
 * pages). Served with these types, as attachments unless the files route
 * says otherwise, so nothing here runs in a browser.
 */
export const FILE_MIMES: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  txt: "text/plain",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Page titles are held to the page route's limit. */
export const IMPORT_TITLE_MAX = 500;

export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function baseName(path: string): string {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** A title from a file or folder name: extension dropped, whitespace tidied, held to the limit. */
export function titleFromName(name: string, stripExtension: boolean): string {
  let title = stripExtension ? name.replace(/\.[^.]+$/, "") : name;
  title = cleanTitle(title);
  return title.slice(0, IMPORT_TITLE_MAX);
}

/** Whitespace tidied; control, C1 and bidirectional-override characters dropped (they can disguise a title). */
export function cleanTitle(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, IMPORT_TITLE_MAX);
}

function isHidden(path: string): boolean {
  return path.startsWith("__MACOSX/") || path.split("/").some((s) => s.startsWith("."));
}

interface Source {
  path: string;
  entry: ZipEntry;
}

const NOTION_ID_RE = /\s+[0-9a-f]{32}$/i;

/** Notion names a page `Title <32 hex>`: the title without its id. */
export function notionTitle(name: string): string {
  return name.replace(NOTION_ID_RE, "");
}

export interface PlanOptions {
  /** Notion's CSV files, read by the runner, by their normalized path in the zip. */
  csv?: ReadonlyMap<string, string>;
}

/** The CSVs a Notion plan reads (each database's `_all.csv` when there is one): normalized path → entry. */
export function csvEntries(entries: readonly ZipEntry[]): Map<string, ZipEntry> {
  const out = new Map<string, ZipEntry>();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const path = normalizeEntryPath(entry.rawName);
    // The first of a path wins, as in planImport.
    if (path && !isHidden(path) && /\.csv$/i.test(path) && entry.usize <= IMPORT_TEXT_ENTRY_MAX_BYTES && !out.has(path)) out.set(path, entry);
  }
  return out;
}

export function planImport(entries: ZipEntry[], source: ImportSource, zipName: string, options: PlanOptions = {}): Plan {
  const notion = source === "notion";
  const errors: ImportErrorLine[] = [];
  const files: Source[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const path = normalizeEntryPath(entry.rawName);
    if (path === null) {
      errors.push({ path: entry.rawName.slice(0, 200), reason: "Skipped: not a safe path inside the zip" });
      continue;
    }
    if (isHidden(path)) continue;
    // A part zip's entries arrive on their own, with their archive.
    if (notion && !entry.archive && /\.zip$/i.test(path)) continue;
    if (seen.has(path)) {
      errors.push({ path, reason: "Skipped: the zip holds this path twice" });
      continue;
    }
    seen.add(path);
    files.push({ path, entry });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // One folder holding everything is the import's top, not a page of its own.
  let rootTitle = notion ? "Notion import" : titleFromName(zipName, true) || "Import";
  let prefix = "";
  const tops = new Set(files.map((f) => f.path.split("/")[0]!));
  if (tops.size === 1 && files.every((f) => f.path.includes("/"))) {
    const top = [...tops][0]!;
    // Notion's own wrapper folder (`Export-<id>`) names nothing.
    if (!(notion && /^Export-[0-9a-f-]+$/i.test(top))) rootTitle = titleFromName(notion ? notionTitle(top) : top, false) || rootTitle;
    prefix = `${top}/`;
  }

  const nameOf = (name: string, strip: boolean) => {
    const base = strip ? name.replace(/\.[^.]+$/, "") : name;
    return titleFromName(notion ? notionTitle(base) : base, false) || "Untitled";
  };

  const pages = new Map<string, Source>();
  const images: Source[] = [];
  const attachments: Source[] = [];
  /** Notion databases: the CSV's path (without prefix) → its text. */
  const csvByDir = new Map<string, { path: string; text: string }>();
  for (const file of files) {
    const path = file.path.slice(prefix.length);
    const ext = extensionOf(path);
    if (MARKDOWN_RE.test(path)) {
      if (file.entry.usize > IMPORT_TEXT_ENTRY_MAX_BYTES) {
        errors.push({ path, reason: `Skipped: larger than ${IMPORT_TEXT_ENTRY_MAX_BYTES / (1024 * 1024)} MB` });
        continue;
      }
      pages.set(path, { path, entry: file.entry });
    } else if (IMAGE_MIMES[ext]) {
      if (file.entry.usize > IMPORT_IMAGE_MAX_BYTES) {
        errors.push({ path, reason: `Skipped: images can be at most ${IMPORT_IMAGE_MAX_BYTES / (1024 * 1024)} MB` });
        continue;
      }
      images.push({ path, entry: file.entry });
    } else if (FILE_MIMES[ext]) {
      if (file.entry.usize > IMPORT_IMAGE_MAX_BYTES) {
        errors.push({ path, reason: `Skipped: files can be at most ${IMPORT_IMAGE_MAX_BYTES / (1024 * 1024)} MB` });
        continue;
      }
      attachments.push({ path, entry: file.entry });
    } else if (notion && ext === "csv") {
      const text = options.csv?.get(file.path);
      if (text === undefined) {
        errors.push({ path, reason: "Skipped: the CSV could not be read, or is over the size limits" });
        continue;
      }
      const all = /_all\.csv$/i.test(path);
      const dir = path.replace(/(_all)?\.csv$/i, "");
      const existing = csvByDir.get(dir);
      // Notion writes `DB.csv` (the view) and `DB_all.csv` (every row): keep the latter.
      if (!existing || all) csvByDir.set(dir, { path, text });
    } else {
      errors.push({ path, reason: ext ? `Skipped: .${ext} files are not imported` : "Skipped: not a Markdown file or an image" });
    }
  }

  // Databases: their columns, and which Markdown files are their rows.
  interface Db {
    path: string;
    dir: string;
    columns: InferredColumn[];
    titleIndex: number;
    rows: string[][];
  }
  const databases = new Map<string, Db>();
  for (const [dir, { path, text }] of csvByDir) {
    let table: string[][];
    try {
      table = parseCsv(text);
    } catch (err) {
      errors.push({ path, reason: `Skipped: ${err instanceof CsvError ? err.message : "the CSV could not be read"}` });
      continue;
    }
    const header = table[0] ?? ["Name"];
    const rows = table.slice(1).map((r) => header.map((_, i) => r[i] ?? ""));
    const titleIndex = titleColumn(header);
    const used = new Set<string>();
    const columns = header.map((raw, i) => {
      const base = cleanTitle(raw).slice(0, 100) || `Column ${i + 1}`;
      let name = base;
      for (let n = 2; used.has(name.toLowerCase()); n++) {
        const suffix = ` ${n}`;
        name = `${base.slice(0, 100 - suffix.length)}${suffix}`;
      }
      used.add(name.toLowerCase());
      return inferColumn(name, rows.map((r) => r[i]!));
    });
    databases.set(dir, { path, dir, columns, titleIndex, rows });
  }

  // A row's page is a Markdown file in its database's folder.
  const rowOf = new Map<string, string>(); // md path → database dir
  for (const path of pages.keys()) {
    const dir = dirOf(path);
    if (databases.has(dir)) rowOf.set(path, dir);
  }

  // Every Markdown page's path, rows included (rows leave `pages` below).
  const allMd = new Set(pages.keys());

  // The folders that hold a page somewhere below them.
  const pageDirs = new Set<string>();
  for (const path of [...pages.keys(), ...[...databases.values()].map((d) => d.path)]) {
    for (let dir = dirOf(path); dir !== ""; dir = dirOf(dir)) pageDirs.add(dir);
  }

  /** The item whose page stands for folder `dir` ("" = the root). */
  const pageOfDir = (dir: string): string | null => {
    if (dir === "") return null;
    const db = databases.get(dir);
    if (db) return db.path;
    if (allMd.has(`${dir}.md`)) return `${dir}.md`;
    if (allMd.has(`${dir}.markdown`)) return `${dir}.markdown`;
    return `${dir}/`;
  };
  /** The nearest folder at or above `dir` that is a page; a page goes under a database only as its row. */
  const owningPage = (dir: string): string | null => {
    for (let d = dir; d !== ""; d = dirOf(d)) {
      if (databases.has(d)) continue;
      if (pageDirs.has(d) || allMd.has(`${d}.md`) || allMd.has(`${d}.markdown`)) {
        const owner = pageOfDir(d);
        if (owner !== null && [...databases.values()].some((db) => db.path === owner)) continue;
        return owner;
      }
    }
    return null;
  };

  const items: PlannedItem[] = [];
  let inflatedBytes = 0;
  const depthOf = (path: string) => path.replace(/\/$/, "").split("/").length;
  const fromEntry = (entry: ZipEntry) => ({
    zipOffset: entry.offset,
    csize: entry.csize,
    usize: entry.usize,
    method: entry.method,
    crc: entry.crc,
    flags: entry.flags,
    archive: entry.archive ?? null,
  });
  const noEntry = { zipOffset: null, csize: null, usize: null, method: null, crc: null, flags: null };

  for (const dir of [...pageDirs].sort()) {
    if (pageOfDir(dir) !== `${dir}/`) continue;
    items.push({
      path: `${dir}/`,
      kind: "folder",
      parentPath: owningPage(dirOf(dir)),
      depth: depthOf(dir),
      title: nameOf(baseName(dir), false),
      ...noEntry,
    });
  }
  for (const db of databases.values()) {
    items.push({
      path: db.path,
      kind: "database",
      parentPath: owningPage(dirOf(db.path)),
      depth: depthOf(db.path),
      title: nameOf(baseName(db.dir), false),
      ...noEntry,
      data: JSON.stringify({ columns: db.columns, titleIndex: db.titleIndex }),
    });
    // CSV rows, each matched to the first Markdown row of the same title.
    const unmatched = new Map<string, string[]>();
    for (const path of [...rowOf.keys()].filter((p) => rowOf.get(p) === db.dir).sort()) {
      const title = nameOf(baseName(path), true);
      unmatched.set(title, [...(unmatched.get(title) ?? []), path]);
    }
    db.rows.forEach((cells, n) => {
      const title = cleanTitle(cells[db.titleIndex] ?? "") || "Untitled";
      const md = unmatched.get(title)?.shift();
      const source = md ? pages.get(md)! : null;
      if (md) pages.delete(md);
      if (source) inflatedBytes += source.entry.usize;
      items.push({
        path: md ?? `${db.path}#${n + 1}`,
        kind: "row",
        parentPath: db.path,
        depth: depthOf(db.path) + 1,
        title,
        ...(source ? fromEntry(source.entry) : noEntry),
        data: JSON.stringify({ cells }),
      });
    });
    // Row pages the CSV does not list are rows with no values.
    for (const paths of unmatched.values()) {
      for (const md of paths) {
        const source = pages.get(md)!;
        pages.delete(md);
        inflatedBytes += source.entry.usize;
        items.push({
          path: md,
          kind: "row",
          parentPath: db.path,
          depth: depthOf(md),
          title: nameOf(baseName(md), true),
          ...fromEntry(source.entry),
          data: null,
        });
      }
    }
  }
  for (const { path, entry } of pages.values()) {
    inflatedBytes += entry.usize;
    items.push({
      path,
      kind: "page",
      parentPath: owningPage(dirOf(path)),
      depth: depthOf(path),
      title: nameOf(baseName(path), true),
      ...fromEntry(entry),
    });
  }
  for (const { path, entry, kind } of [
    ...images.map((i) => ({ ...i, kind: "image" as const })),
    ...attachments.map((a) => ({ ...a, kind: "file" as const })),
  ]) {
    inflatedBytes += entry.usize;
    items.push({
      path,
      kind,
      parentPath: owningPage(dirOf(path)),
      depth: depthOf(path),
      title: baseName(path),
      ...fromEntry(entry),
    });
  }
  // A database's rows are items as much as the zip's entries are.
  if (items.length > IMPORT_ENTRIES_MAX) throw new ZipError(`The export plans more than ${IMPORT_ENTRIES_MAX} pages, rows and images`);
  if (inflatedBytes > IMPORT_INFLATED_TOTAL_MAX_BYTES) {
    throw new ZipError(`The zip inflates to more than ${IMPORT_INFLATED_TOTAL_MAX_BYTES / (1024 * 1024)} MB`);
  }
  return { rootTitle, items, errors, inflatedBytes };
}
