// Export (keeper-release KR-6, design §4): a page, or a page and the pages
// under it, as Markdown or HTML.
//
// One page is one file. A subtree is a zip laid out the way Notion lays out
// its exports, so the importer (KR-4, KR-5) reads it back: `Title.md` and,
// beside it, a folder `Title/` with its children and its files; a database is
// `Title.csv` with its rows as pages in `Title/`. Links between exported
// pages and to exported files become relative paths; anything else stays as
// it was (a `keeper://` link) or becomes text.

import type { MarkdownBlock, MarkdownInlineContent, MarkdownTableContent } from "@saas/blocks/markdown";
import type { DateValue, PropertyValue } from "@saas/contracts/databases";
import type { DbProperty } from "@saas/db/databases";
import { FILE_URL_PREFIX } from "@saas/contracts/pages";

/** A page in the export, as the walk found it. */
export interface ExportPage {
  id: string;
  /** Public id, `pg_…`. */
  publicId: string;
  parentId: string | null;
  kind: string;
  title: string;
}

export interface ExportFile {
  /** Public id, `file_…`. */
  publicId: string;
  pageId: string;
  name: string;
}

/** What a file name may not hold, on any system the zip might be opened on. */
export function safeFileName(raw: string, fallback = "Untitled"): string {
  const cleaned = raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 100)
    .replace(/[\s.]+$/, "")
    .trim();
  // Names Windows will not create.
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(cleaned)) return `${cleaned}_`;
  return cleaned || fallback;
}

/** Picks a name not yet used in one folder: "Notes", "Notes (2)", … (case ignored). */
export function uniqueIn(used: Set<string>, base: string, ext = ""): string {
  let name = base;
  for (let n = 2; used.has(`${name}${ext}`.toLowerCase()); n++) name = `${base} (${n})`;
  used.add(`${name}${ext}`.toLowerCase());
  return name;
}

/** `to` relative to the folder of `from`, each segment percent-encoded for a Markdown or HTML link. */
export function relativePath(from: string, to: string): string {
  const a = from.split("/").slice(0, -1);
  const b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const up = a.slice(i).map(() => "..");
  return [...up, ...b.slice(i)].map((s) => (s === ".." ? s : encodeURIComponent(s))).join("/");
}

export interface Layout {
  /** page id → the path of its file (without extension). */
  base: Map<string, string>;
  /** file public id → its path in the zip. */
  files: Map<string, string>;
}

/** Where every page and file goes in the zip. Pages are in walk order: parents before children. */
export function layOut(pages: readonly ExportPage[], files: readonly ExportFile[], rootId: string): Layout {
  const base = new Map<string, string>();
  const used = new Map<string, Set<string>>();
  const folderOf = (pageId: string | null) => (pageId === null ? "" : `${base.get(pageId)!}/`);
  const usedIn = (folder: string) => {
    let set = used.get(folder);
    if (!set) used.set(folder, (set = new Set()));
    return set;
  };
  for (const page of pages) {
    const folder = page.id === rootId ? "" : folderOf(page.parentId);
    const set = usedIn(folder);
    let name = safeFileName(page.title);
    // A page takes its folder and every file name it may be written as.
    const taken = (n: string) => [n, `${n}.md`, `${n}.html`, `${n}.csv`].some((x) => set.has(x.toLowerCase()));
    for (let n = 2; taken(name); n++) name = `${safeFileName(page.title)} (${n})`;
    for (const x of [name, `${name}.md`, `${name}.html`, `${name}.csv`]) set.add(x.toLowerCase());
    base.set(page.id, `${folder}${name}`);
  }
  const filePaths = new Map<string, string>();
  for (const file of files) {
    const owner = base.get(file.pageId);
    if (!owner) continue;
    const folder = `${owner}/`;
    const name = safeFileName(file.name, "file");
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    filePaths.set(file.publicId, `${folder}${uniqueIn(usedIn(folder), stem, ext)}${ext}`);
  }
  return { base, files: filePaths };
}

export interface Links {
  /** The path (with extension) of the file being written. */
  from: string;
  /** The exported path (with extension) of a page by public id, or null when it is not in the export. */
  pagePath: (publicId: string) => string | null;
  pageTitle: (publicId: string) => string;
  filePath: (publicId: string) => string | null;
}

function rewriteInline(items: readonly MarkdownInlineContent[], links: Links): MarkdownInlineContent[] {
  return items.map((item) => {
    if (item.type !== "pageLink") return item;
    const id = String((item.props as { pageId?: unknown } | undefined)?.pageId ?? "");
    const path = links.pagePath(id);
    if (!path) return { type: "text", text: links.pageTitle(id), styles: {} };
    return { type: "link", href: relativePath(links.from, path), content: [{ type: "text", text: links.pageTitle(id), styles: {} }] };
  });
}

/** The blocks with page links and file URLs pointing into the export (for Markdown). */
export function rewriteForExport(blocks: readonly MarkdownBlock[], links: Links): MarkdownBlock[] {
  return blocks.map((block) => {
    const next: MarkdownBlock = { ...block };
    const props = block.props as Record<string, unknown> | undefined;
    if (props && typeof props.url === "string" && props.url.startsWith(FILE_URL_PREFIX)) {
      const path = links.filePath(props.url.slice(FILE_URL_PREFIX.length));
      if (path) next.props = { ...props, url: relativePath(links.from, path) };
    }
    if (block.type === "database" && props && typeof props.databaseId === "string") {
      const path = links.pagePath(props.databaseId);
      if (path) {
        // An inline database is a link to its table in the export.
        return {
          ...(block.id !== undefined ? { id: block.id } : {}),
          type: "paragraph",
          props: {},
          content: [{ type: "link", href: relativePath(links.from, path), content: [{ type: "text", text: links.pageTitle(props.databaseId), styles: {} }] }],
          children: [],
        };
      }
    }
    if (Array.isArray(block.content)) next.content = rewriteInline(block.content, links);
    else if (block.content && typeof block.content === "object") {
      const table = block.content as MarkdownTableContent;
      next.content = {
        ...table,
        rows: table.rows.map((row) => ({
          cells: row.cells.map((cell) => (Array.isArray(cell) ? rewriteInline(cell, links) : { ...cell, content: rewriteInline(cell.content, links) })),
        })),
      };
    }
    if (block.children) next.children = rewriteForExport(block.children, links);
    return next;
  });
}

/** A page's Markdown file: the title as front matter (what the importer reads back), then the content. */
export function markdownFile(title: string, body: string): string {
  return `---\ntitle: ${JSON.stringify(title || "Untitled")}\n---\n\n${body.trim()}\n`;
}

function csvCell(value: string): string {
  // A spreadsheet runs a cell that starts with these as a formula.
  const isNumber = value.trim() !== "" && Number.isFinite(Number(value));
  const guarded = !isNumber && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

function formatDate(value: DateValue): string {
  return value.end ? `${value.start} → ${value.end}` : value.start;
}

/** A row's value as the text a CSV cell holds; types with no text (people, files, computed) are empty. */
export function cellText(property: Pick<DbProperty, "type" | "config">, value: PropertyValue | undefined): string {
  if (value === undefined || value === null) return "";
  const optionName = (id: unknown) => property.config.options?.find((o) => o.id === id)?.name ?? "";
  switch (property.type) {
    case "select":
    case "status":
      return optionName(value);
    case "multi_select":
      return Array.isArray(value) ? value.map(optionName).filter(Boolean).join(", ") : "";
    case "checkbox":
      return value === true ? "Yes" : "No";
    case "number":
      return typeof value === "number" ? String(value) : "";
    case "date":
      return typeof value === "object" && !Array.isArray(value) ? formatDate(value as DateValue) : "";
    case "text":
    case "url":
    case "email":
    case "phone":
      return typeof value === "string" ? value : "";
    default:
      return "";
  }
}

/** A database as CSV: Name, then each property in order; one line per row. */
export function databaseCsv(
  properties: readonly Pick<DbProperty, "id" | "name" | "type" | "config">[],
  rows: ReadonlyArray<{ title: string; values: Map<string, PropertyValue> | undefined }>,
): string {
  const header = ["Name", ...properties.map((p) => p.name)];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push([row.title, ...properties.map((p) => cellText(p, row.values?.get(p.id)))].map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}
