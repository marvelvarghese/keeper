// An imported Markdown file's content, made safe to write (KR-4).
//
// The file is untrusted. `markdownToBlocks` already keeps raw HTML as literal
// text, so nothing renders as markup. What is left to decide here is where
// links and images point:
//   • a relative link to another page of the import becomes a page link;
//   • a relative image becomes the file uploaded from the zip;
//   • http, https and mailto links stay; every other scheme (javascript:,
//     data:, file:, keeper:, …) and anything that climbs out of the zip is
//     dropped, keeping the link's text.

import { FILE_URL_PREFIX } from "@saas/contracts/pages";
import { markdownToBlocks, type MarkdownBlock, type MarkdownInlineContent, type MarkdownTableContent } from "@saas/blocks/markdown";
import { resolveRelative } from "./zip.js";

export interface FrontMatter {
  title: string | null;
  body: string;
}

const FRONT_MATTER_RE = /^---[ \t]*\r?\n([\s\S]{0,65536}?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** Splits YAML front matter off the top of a file and reads its `title:` (nothing else). */
export function splitFrontMatter(text: string): FrontMatter {
  const source = text.startsWith("\ufeff") ? text.slice(1) : text;
  const match = FRONT_MATTER_RE.exec(source);
  if (!match) return { title: null, body: source };
  let title: string | null = null;
  for (const line of match[1]!.split(/\r?\n/)) {
    const m = /^title:\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[1]!.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    value = value.replace(/\s+/g, " ").trim();
    if (value) title = value;
    break;
  }
  return { title, body: source.slice(match[0].length) };
}

export type LinkTarget =
  | { kind: "page"; pageId: string }
  | { kind: "file"; fileId: string }
  | { kind: "external"; href: string };

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);

/**
 * What an href in the file at `fromPath` means: an external link with a safe
 * scheme, or the zip path it names (resolved and percent-decoded). Null for
 * anything else.
 */
export function classifyHref(fromPath: string, rawHref: string): { external: string } | { path: string } | null {
  const href = rawHref.trim();
  if (href === "" || href.startsWith("#")) return null;
  const scheme = SCHEME_RE.exec(href);
  if (scheme) return SAFE_SCHEMES.has(scheme[1]!.toLowerCase()) ? { external: href } : null;
  if (href.startsWith("//")) return null;
  const bare = href.replace(/[?#].*$/, "");
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    decoded = bare;
  }
  const path = resolveRelative(fromPath, decoded);
  return path === null ? null : { path };
}

/** Every href and image url the blocks hold, for one lookup of their targets. */
export function collectHrefs(blocks: readonly MarkdownBlock[]): string[] {
  const out = new Set<string>();
  const inline = (items: readonly MarkdownInlineContent[]) => {
    for (const item of items) if (item.type === "link" && typeof item.href === "string") out.add(item.href);
  };
  const walk = (list: readonly MarkdownBlock[]) => {
    for (const block of list) {
      if (typeof block.props?.url === "string") out.add(block.props.url);
      if (Array.isArray(block.content)) inline(block.content);
      else if (block.content && typeof block.content === "object") {
        for (const row of (block.content as MarkdownTableContent).rows) {
          for (const cell of row.cells) inline(Array.isArray(cell) ? cell : cell.content);
        }
      }
      if (block.children) walk(block.children);
    }
  };
  walk(blocks);
  return [...out];
}

type Resolve = (href: string) => LinkTarget | null;

function textOf(item: MarkdownInlineContent): MarkdownInlineContent[] {
  if (item.type === "link" && Array.isArray(item.content)) return item.content as MarkdownInlineContent[];
  return [];
}

function rewriteInline(items: readonly MarkdownInlineContent[], resolve: Resolve): MarkdownInlineContent[] {
  const out: MarkdownInlineContent[] = [];
  for (const item of items) {
    if (item.type === "link") {
      const target = typeof item.href === "string" ? resolve(item.href) : null;
      if (target?.kind === "page") out.push({ type: "pageLink", props: { pageId: target.pageId } });
      else if (target?.kind === "external") out.push({ ...item, href: target.href });
      else out.push(...textOf(item));
      continue;
    }
    // A page link can only come from this import; one written into the file
    // (keeper://page/…) names a page the file's author picked, not the importer.
    if (item.type === "pageLink") continue;
    out.push(item);
  }
  return out;
}

const URL_BLOCKS = new Set(["image", "video", "audio", "file"]);

/** The blocks with every link and image pointed where `resolve` says, or dropped. */
export function rewriteBlocks(blocks: readonly MarkdownBlock[], resolve: Resolve): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  for (const block of blocks) {
    const next: MarkdownBlock = { ...block };
    if (URL_BLOCKS.has(block.type) && typeof block.props?.url === "string") {
      const target = resolve(block.props.url);
      const url =
        target?.kind === "file"
          ? `${FILE_URL_PREFIX}${target.fileId}`
          : target?.kind === "external" && /^https?:/i.test(target.href)
            ? target.href
            : null;
      if (url === null) {
        const name = typeof block.props.name === "string" && block.props.name ? block.props.name : block.type;
        out.push({
          ...(block.id !== undefined ? { id: block.id } : {}),
          type: "paragraph",
          props: {},
          content: [{ type: "text", text: `[${name}]`, styles: {} }],
          children: [],
        });
        continue;
      }
      next.props = { ...block.props, url };
    } else if (block.type === "bookmark" && typeof block.props?.url === "string" && !/^https?:\/\//i.test(block.props.url)) {
      continue;
    }
    // A paragraph that is only a link to an imported file is that file's block.
    if (block.type === "paragraph" && Array.isArray(block.content) && block.content.length === 1 && block.content[0]!.type === "link") {
      const link = block.content[0] as { href?: unknown; content?: Array<{ text?: unknown }> };
      const target = typeof link.href === "string" ? resolve(link.href) : null;
      if (target?.kind === "file") {
        const name = (link.content ?? []).map((t) => String(t.text ?? "")).join("") || "file";
        const kind = /\.(mp4|webm|mov|m4v)$/i.test(name) ? "video" : /\.(mp3|wav|m4a)$/i.test(name) ? "audio" : "file";
        out.push({
          ...(block.id !== undefined ? { id: block.id } : {}),
          type: kind,
          props: { url: `${FILE_URL_PREFIX}${target.fileId}`, name, caption: "" },
          children: [],
        });
        continue;
      }
    }
    if (Array.isArray(block.content)) {
      next.content = rewriteInline(block.content, resolve);
    } else if (block.content && typeof block.content === "object") {
      const table = block.content as MarkdownTableContent;
      next.content = {
        ...table,
        rows: table.rows.map((row) => ({
          cells: row.cells.map((cell) =>
            Array.isArray(cell) ? rewriteInline(cell, resolve) : { ...cell, content: rewriteInline(cell.content, resolve) },
          ),
        })),
      };
    }
    if (block.children) next.children = rewriteBlocks(block.children, resolve);
    out.push(next);
  }
  return out;
}

/** Decodes a file's bytes as UTF-8 (a BOM dropped, bad sequences replaced). */
export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

/** Markdown is parsed in pieces of about this many characters. */
export const MARKDOWN_CHUNK = 16 * 1024;
/** A piece that cannot be split below this is kept as plain text, not parsed. */
export const MARKDOWN_CHUNK_HARD_MAX = 64 * 1024;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * `markdownToBlocks`, bounded. The parser's tree costs about a thousand times
 * its input on hostile text (thousands of links or emphasis runs), so a file
 * is cut at blank lines outside code fences into pieces of about
 * `MARKDOWN_CHUNK` characters and each piece parsed on its own. A piece with
 * no place to cut (one enormous paragraph or an unclosed fence) is plain text.
 * What a cut can change: a list or a reference link spanning a blank line at
 * a cut becomes two lists, or keeps its text.
 */
export function parseMarkdownBounded(text: string, idGenerator: () => string): MarkdownBlock[] {
  const pieces: string[] = [];
  let current: string[] = [];
  let size = 0;
  let fence: string | null = null;
  const flush = () => {
    if (current.length > 0) pieces.push(current.join("\n"));
    current = [];
    size = 0;
  };
  for (const line of text.split(/\r?\n/)) {
    const marker = FENCE_RE.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker[0]!.repeat(marker.length);
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    }
    if (fence === null && line.trim() === "" && size >= MARKDOWN_CHUNK) {
      flush();
      continue;
    }
    current.push(line);
    size += line.length + 1;
  }
  flush();

  const blocks: MarkdownBlock[] = [];
  for (const piece of pieces) {
    if (piece.length > MARKDOWN_CHUNK_HARD_MAX) {
      for (let i = 0; i < piece.length; i += 8 * 1024) {
        blocks.push({
          id: idGenerator(),
          type: "paragraph",
          props: {},
          content: [{ type: "text", text: piece.slice(i, i + 8 * 1024), styles: {} }],
          children: [],
        });
      }
      continue;
    }
    blocks.push(...markdownToBlocks(piece, { idGenerator }));
  }
  return blocks;
}

function plainText(block: MarkdownBlock): string {
  if (!Array.isArray(block.content)) return "";
  return block.content
    .map((item) => (item.type === "text" ? String(item.text) : item.type === "link" && Array.isArray(item.content) ? item.content.map((c) => String((c as { text?: unknown }).text ?? "")).join("") : ""))
    .join("");
}

/**
 * KR-5: what Notion writes above a page's content. Every exported page starts
 * with its title as a heading; a database row then lists its properties as
 * `Name: value` lines. The title is the page's and the values are its row's,
 * so neither is kept as content.
 */
export function stripNotionPreamble(blocks: MarkdownBlock[], title: string, columns: readonly string[]): MarkdownBlock[] {
  let start = 0;
  const first = blocks[0];
  if (first && first.type === "heading" && plainText(first).trim() === title.trim()) start = 1;
  if (columns.length > 0) {
    const names = new Set(columns.map((c) => c.trim()));
    while (start < blocks.length && blocks[start]!.type === "paragraph") {
      const lines = plainText(blocks[start]!).split("\n").filter((l) => l.trim() !== "");
      if (lines.length === 0 || !lines.every((l) => names.has(l.slice(0, l.indexOf(":")).trim()) && l.includes(":"))) break;
      start++;
    }
  }
  return blocks.slice(start);
}
