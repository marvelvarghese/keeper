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
  IMPORT_IMAGE_MAX_BYTES,
  IMPORT_INFLATED_TOTAL_MAX_BYTES,
  IMPORT_TEXT_ENTRY_MAX_BYTES,
  type ImportErrorLine,
  type ImportSource,
} from "@saas/contracts/imports";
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

export function planImport(entries: ZipEntry[], source: ImportSource, zipName: string): Plan {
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
    if (seen.has(path)) {
      errors.push({ path, reason: "Skipped: the zip holds this path twice" });
      continue;
    }
    seen.add(path);
    files.push({ path, entry });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // One folder holding everything is the import's top, not a page of its own.
  let rootTitle = titleFromName(zipName, true) || "Import";
  let prefix = "";
  const tops = new Set(files.map((f) => f.path.split("/")[0]!));
  if (tops.size === 1 && files.every((f) => f.path.includes("/"))) {
    const top = [...tops][0]!;
    rootTitle = titleFromName(top, false) || rootTitle;
    prefix = `${top}/`;
  }

  void source; // KR-5 reads Notion's names; a Markdown folder needs no more.

  const pages = new Map<string, Source>();
  const images: Source[] = [];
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
    } else {
      errors.push({ path, reason: ext ? `Skipped: .${ext} files are not imported` : "Skipped: not a Markdown file or an image" });
    }
  }

  // The folders that hold a page somewhere below them.
  const pageDirs = new Set<string>();
  for (const path of pages.keys()) {
    for (let dir = dirOf(path); dir !== ""; dir = dirOf(dir)) pageDirs.add(dir);
  }

  /** The item whose page stands for folder `dir` ("" = the root). */
  const pageOfDir = (dir: string): string | null => {
    if (dir === "") return null;
    if (pages.has(`${dir}.md`)) return `${dir}.md`;
    if (pages.has(`${dir}.markdown`)) return `${dir}.markdown`;
    return `${dir}/`;
  };
  /** The nearest folder at or above `dir` that is a page. */
  const owningPage = (dir: string): string | null => {
    for (let d = dir; d !== ""; d = dirOf(d)) {
      if (pageDirs.has(d) || pages.has(`${d}.md`) || pages.has(`${d}.markdown`)) return pageOfDir(d);
    }
    return null;
  };

  const items: PlannedItem[] = [];
  let inflatedBytes = 0;
  const depthOf = (path: string) => path.replace(/\/$/, "").split("/").length;

  for (const dir of [...pageDirs].sort()) {
    if (pageOfDir(dir) !== `${dir}/`) continue;
    items.push({
      path: `${dir}/`,
      kind: "folder",
      parentPath: owningPage(dirOf(dir)),
      depth: depthOf(dir),
      title: titleFromName(baseName(dir), false) || "Untitled",
      zipOffset: null,
      csize: null,
      usize: null,
      method: null,
      crc: null,
      flags: null,
    });
  }
  for (const { path, entry } of pages.values()) {
    inflatedBytes += entry.usize;
    items.push({
      path,
      kind: "page",
      parentPath: owningPage(dirOf(path)),
      depth: depthOf(path),
      title: titleFromName(baseName(path), true) || "Untitled",
      zipOffset: entry.offset,
      csize: entry.csize,
      usize: entry.usize,
      method: entry.method,
      crc: entry.crc,
      flags: entry.flags,
    });
  }
  for (const { path, entry } of images) {
    inflatedBytes += entry.usize;
    items.push({
      path,
      kind: "image",
      parentPath: owningPage(dirOf(path)),
      depth: depthOf(path),
      title: baseName(path),
      zipOffset: entry.offset,
      csize: entry.csize,
      usize: entry.usize,
      method: entry.method,
      crc: entry.crc,
      flags: entry.flags,
    });
  }
  if (inflatedBytes > IMPORT_INFLATED_TOTAL_MAX_BYTES) {
    throw new ZipError(`The zip inflates to more than ${IMPORT_INFLATED_TOTAL_MAX_BYTES / (1024 * 1024)} MB`);
  }
  return { rootTitle, items, errors, inflatedBytes };
}
