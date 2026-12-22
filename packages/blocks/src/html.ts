// keeper-sharing KS-9 (design §2.3): a page's blocks as HTML for a public
// page. Everything that reaches the output is escaped; a link keeps only an
// http, https or mailto address; a link to another Keeper page becomes the
// caller's public URL for it when it is inside the published tree, and plain
// text otherwise. Nothing here knows about the workspace: the caller says
// which pages are in the tree.

import type { MarkdownBlock, MarkdownInlineContent, MarkdownTableCell, MarkdownTableContent } from "./markdown.js";

export interface BlocksToHtmlOptions {
  /**
   * The public URL of a Keeper page inside the published tree, or null when
   * it is outside it (the link is then dropped and its text kept).
   */
  pageHref: (pageId: string) => string | null;
  /** Titles of pages a page link names, to show for the link. */
  pageTitles?: ReadonlyMap<string, string>;
  /** An inline database's title (it renders as the title and "Not published"). */
  databaseTitle?: (databaseId: string) => string | null;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for an HTML text node or a double- or single-quoted attribute. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** `/p/pg_…` (an app page URL) or a bare `pg_…`: the page it names. */
const PAGE_HREF_RE = /^(?:https?:\/\/[^/]+)?\/p\/(pg_[A-Za-z0-9]+)(?:[?#].*)?$/;

/**
 * The address a link may keep: an absolute http, https or mailto URL,
 * normalised by the URL parser, or null. Relative URLs, `javascript:`,
 * `data:`, `vbscript:`, protocol-relative `//host` and anything that does not
 * parse are dropped.
 */
export function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0 || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") return null;
  // The parsed form: no raw control characters or quotes survive into it.
  return url.href;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function styled(text: string, styles: Record<string, unknown> | undefined): string {
  let out = escapeHtml(text).replace(/\n/g, "<br>");
  if (!styles) return out;
  if (styles.code === true) out = `<code>${out}</code>`;
  if (styles.bold === true) out = `<strong>${out}</strong>`;
  if (styles.italic === true) out = `<em>${out}</em>`;
  if (styles.underline === true) out = `<u>${out}</u>`;
  if (styles.strike === true) out = `<s>${out}</s>`;
  return out;
}

function linkTo(href: string | null, inner: string): string {
  if (!href) return inner;
  return `<a href="${escapeHtml(href)}" rel="noopener noreferrer nofollow">${inner}</a>`;
}

function inline(nodes: readonly MarkdownInlineContent[] | undefined, opts: BlocksToHtmlOptions): string {
  if (!Array.isArray(nodes)) return "";
  let out = "";
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    switch (node.type) {
      case "text": {
        const n = node as { text?: unknown; styles?: Record<string, unknown> };
        out += styled(str(n.text), n.styles);
        break;
      }
      case "link": {
        const n = node as { href?: unknown; content?: MarkdownInlineContent[] };
        const inner = inline(n.content, opts);
        const page = PAGE_HREF_RE.exec(str(n.href).trim());
        out += page ? linkTo(opts.pageHref(page[1]!), inner) : linkTo(safeHref(str(n.href)), inner);
        break;
      }
      case "pageLink": {
        const pageId = str((node as { props?: { pageId?: unknown } }).props?.pageId);
        const href = pageId ? opts.pageHref(pageId) : null;
        // Outside the tree the title is not shown either: it would say what is there.
        const title = href ? (opts.pageTitles?.get(pageId) ?? "Untitled") : "Page not published";
        out += linkTo(href, escapeHtml(title));
        break;
      }
      case "mention": {
        // A member's name is not public: the mention keeps only its sign.
        out += "@";
        break;
      }
      default:
        break;
    }
  }
  return out;
}

function tableHtml(content: MarkdownTableContent, opts: BlocksToHtmlOptions): string {
  const rows = Array.isArray(content.rows) ? content.rows : [];
  const headerRows = typeof content.headerRows === "number" ? content.headerRows : 0;
  let out = "<table><tbody>";
  rows.forEach((row, r) => {
    out += "<tr>";
    for (const cell of Array.isArray(row?.cells) ? row.cells : []) {
      const nodes = Array.isArray(cell) ? cell : (cell as MarkdownTableCell)?.content;
      const tag = r < headerRows ? "th" : "td";
      out += `<${tag}>${inline(nodes, opts)}</${tag}>`;
    }
    out += "</tr>";
  });
  return `${out}</tbody></table>`;
}

const LIST_TAG: Record<string, "ul" | "ol"> = { bulletListItem: "ul", checkListItem: "ul", numberedListItem: "ol", toggleListItem: "ul" };

function blockHtml(block: MarkdownBlock, opts: BlocksToHtmlOptions): string {
  const props = block.props ?? {};
  const content = Array.isArray(block.content) ? block.content : undefined;
  const text = inline(content, opts);
  const children = block.children && block.children.length > 0 ? blocksToHtml(block.children, opts) : "";
  switch (block.type) {
    case "paragraph":
      return `<p>${text}</p>${children}`;
    case "heading": {
      const level = Math.min(Math.max(Number(props.level) || 1, 1), 3);
      return `<h${level}>${text}</h${level}>${children}`;
    }
    case "bulletListItem":
    case "numberedListItem":
    case "toggleListItem":
      return `<li>${text}${children}</li>`;
    case "checkListItem":
      return `<li><input type="checkbox" disabled${props.checked === true ? " checked" : ""}> ${text}${children}</li>`;
    case "quote":
      return `<blockquote>${text}${children}</blockquote>`;
    case "callout":
      return `<aside class="callout"><span aria-hidden="true">${escapeHtml(str(props.emoji))}</span> ${text}${children}</aside>`;
    case "codeBlock": {
      const code = typeof block.content === "string" ? block.content : (content ?? []).map((n) => str((n as { text?: unknown }).text)).join("");
      return `<pre><code>${escapeHtml(code)}</code></pre>${children}`;
    }
    case "divider":
      return `<hr>`;
    case "table":
      return block.content && !Array.isArray(block.content) && typeof block.content === "object"
        ? tableHtml(block.content as MarkdownTableContent, opts)
        : "";
    case "bookmark": {
      const href = safeHref(str(props.url));
      if (!href) return "";
      const title = str(props.title) || href;
      return `<p class="bookmark">${linkTo(href, escapeHtml(title))}</p>`;
    }
    case "image": {
      // Only an outside http(s) picture; a Keeper file stays private (see the status file).
      const src = safeHref(str(props.url));
      if (!src || src.startsWith("mailto:") || PAGE_HREF_RE.test(src) || /\/v1\/organizations\//.test(src)) return "";
      const alt = escapeHtml(str(props.caption) || str(props.name));
      return `<figure><img src="${escapeHtml(src)}" alt="${alt}" loading="lazy" referrerpolicy="no-referrer">${alt ? `<figcaption>${alt}</figcaption>` : ""}</figure>`;
    }
    case "database": {
      const title = opts.databaseTitle?.(str(props.databaseId)) ?? "Database";
      return `<p class="database">${escapeHtml(title)} <span>Not published</span></p>`;
    }
    default:
      // Files, audio, video and anything unknown: nothing (they may name private files).
      return content ? `<p>${text}</p>${children}` : children;
  }
}

/**
 * The blocks as HTML. Consecutive list items of one kind share a list.
 * Safe to put inside a page as it is: every text and attribute is escaped.
 */
export function blocksToHtml(blocks: readonly MarkdownBlock[], opts: BlocksToHtmlOptions): string {
  let out = "";
  let openList: "ul" | "ol" | null = null;
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const list = LIST_TAG[block.type] ?? null;
    if (list !== openList) {
      if (openList) out += `</${openList}>`;
      if (list) out += `<${list}>`;
      openList = list;
    }
    out += blockHtml(block, opts);
  }
  if (openList) out += `</${openList}>`;
  return out;
}
