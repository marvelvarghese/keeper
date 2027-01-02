// BlockNote JSON blocks → HTML, without a DOM (keeper-release KR-6 export;
// written to keeper-sharing KS-9's spec so its public pages can use it too).
//
// Everything that reaches the output is escaped. Links keep only http, https
// and mailto (and, for files and pages, whatever the caller's resolvers
// return, escaped); anything else is text. Nothing here renders markup that
// came from the content: raw HTML in a block is text.

import type { MarkdownBlock, MarkdownInlineContent, MarkdownTableCell, MarkdownTableContent } from "./markdown.js";
import { canonicalLink, embedFor } from "./embeds.js";
import { dateMentionText } from "./reminders.js";

export interface BlocksToHtmlOptions {
  /** Where a page link points (the exported file, a public URL), or null to show its title as text. */
  pageHref?: (pageId: string) => string | null;
  /** A page's title, for page links and inline databases. */
  pageTitle?: (pageId: string) => string;
  /** Where a `keeper://file/<id>` image or file points, or null to leave it out. */
  fileHref?: (fileId: string) => string | null;
  /** KS-9: a mention shows only "@", never the person's name (a public page). */
  anonymousMentions?: boolean;
  /** KB-2: the document's headings, for a table of contents (`tocHeadings`). */
  headings?: ReadonlyArray<{ level: number; text: string }>;
}

/** KB-2: the headings 1 to 3 of a document, depth first, for `headings`. */
export function tocHeadings(blocks: readonly MarkdownBlock[]): Array<{ level: number; text: string }> {
  const out: Array<{ level: number; text: string }> = [];
  const walk = (list: readonly MarkdownBlock[] | undefined) => {
    for (const b of list ?? []) {
      if (b.type === "heading") {
        const level = Number((b.props as { level?: unknown } | undefined)?.level) || 1;
        const text = (Array.isArray(b.content) ? (b.content as Array<{ text?: unknown }>) : []).map((c) => String(c.text ?? "")).join("").trim();
        if (level <= 3 && text) out.push({ level, text });
      }
      walk(b.children);
    }
  };
  walk(blocks);
  return out;
}

const FILE_PREFIX = "keeper://file/";

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** An href with a safe scheme, or null. */
export function safeHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const href = raw.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href);
  if (!scheme) return null;
  return ["http", "https", "mailto"].includes(scheme[1]!.toLowerCase()) ? href : null;
}

function mediaHref(raw: unknown, options: BlocksToHtmlOptions): string | null {
  if (typeof raw !== "string") return null;
  if (raw.startsWith(FILE_PREFIX)) return options.fileHref?.(raw.slice(FILE_PREFIX.length)) ?? null;
  const href = safeHref(raw);
  return href && /^https?:/i.test(href) ? href : null;
}

function styled(text: string, styles: Record<string, unknown> | undefined): string {
  let out = escapeHtml(text).replace(/\n/g, "<br>");
  if (!styles) return out;
  if (styles.code) out = `<code>${out}</code>`;
  if (styles.bold) out = `<strong>${out}</strong>`;
  if (styles.italic) out = `<em>${out}</em>`;
  if (styles.underline) out = `<u>${out}</u>`;
  if (styles.strike) out = `<s>${out}</s>`;
  return out;
}

function inlineHtml(items: readonly MarkdownInlineContent[] | undefined, options: BlocksToHtmlOptions): string {
  if (!Array.isArray(items)) return "";
  let out = "";
  for (const item of items) {
    if (item.type === "text") {
      out += styled(String(item.text ?? ""), item.styles as Record<string, unknown>);
    } else if (item.type === "link") {
      const inner = inlineHtml(item.content as MarkdownInlineContent[], options);
      const href = safeHref(item.href);
      out += href ? `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${inner}</a>` : inner;
    } else if (item.type === "pageLink") {
      const pageId = String((item.props as { pageId?: unknown } | undefined)?.pageId ?? "");
      const title = escapeHtml(options.pageTitle?.(pageId) ?? "Untitled");
      const href = options.pageHref?.(pageId) ?? null;
      out += href ? `<a href="${escapeHtml(href)}">${title}</a>` : title;
    } else if (item.type === "inlineEquation") {
      // keeper-blocks KB-3: the LaTeX source, as text (no KaTeX outside the app).
      const latex = String((item.props as { latex?: unknown } | undefined)?.latex ?? "");
      if (latex) out += `<code class="math">${escapeHtml(latex)}</code>`;
    } else if (item.type === "dateMention") {
      // KB-7: the date; a reminder is its setter's and never shown.
      const text = dateMentionText((item.props ?? {}) as Record<string, unknown>);
      if (text) out += `<time datetime="${escapeHtml(text.split(" ")[0]!)}">${escapeHtml(text)}</time>`;
    } else if (item.type === "mention") {
      out += options.anonymousMentions
        ? `<span class="mention">@</span>`
        : `<span class="mention">@${escapeHtml(String((item.props as { name?: unknown } | undefined)?.name ?? "someone"))}</span>`;
    }
  }
  return out;
}

function cellHtml(cell: MarkdownInlineContent[] | MarkdownTableCell, options: BlocksToHtmlOptions): string {
  return inlineHtml(Array.isArray(cell) ? cell : cell.content, options);
}

const LIST_TAGS: Record<string, "ul" | "ol"> = {
  bulletListItem: "ul",
  numberedListItem: "ol",
  checkListItem: "ul",
  toggleListItem: "ul",
};

function blockHtml(block: MarkdownBlock, options: BlocksToHtmlOptions): string {
  const props = (block.props ?? {}) as Record<string, unknown>;
  const content = Array.isArray(block.content) ? (block.content as MarkdownInlineContent[]) : undefined;
  const children = block.children && block.children.length > 0 ? blocksToHtml(block.children, options) : "";
  switch (block.type) {
    case "heading": {
      const level = Math.min(Math.max(Number(props.level) || 1, 1), 3) + 1; // the page title is the h1
      return `<h${level}>${inlineHtml(content, options)}</h${level}>${children}`;
    }
    case "quote":
      return `<blockquote>${inlineHtml(content, options)}${children}</blockquote>`;
    case "callout":
      return `<aside class="callout"><span aria-hidden="true">${escapeHtml(String(props.emoji ?? "💡"))}</span> ${inlineHtml(content, options)}${children}</aside>`;
    case "codeBlock": {
      const text = typeof block.content === "string" ? block.content : (content ?? []).map((c) => String((c as { text?: unknown }).text ?? "")).join("");
      const language = typeof props.language === "string" ? props.language.replace(/[^a-z0-9+#-]/gi, "") : "";
      return `<pre><code${language ? ` class="language-${language}"` : ""}>${escapeHtml(text)}</code></pre>`;
    }
    case "divider":
      return "<hr>";
    case "table": {
      const table = block.content as MarkdownTableContent | undefined;
      if (!table || !Array.isArray(table.rows)) return "";
      const header = table.headerRows ?? 0;
      const rows = table.rows
        .map((row, r) => {
          const tag = r < header ? "th" : "td";
          return `<tr>${row.cells.map((cell) => `<${tag}>${cellHtml(cell, options)}</${tag}>`).join("")}</tr>`;
        })
        .join("");
      return `<table>${rows}</table>`;
    }
    case "image": {
      const src = mediaHref(props.url, options);
      const alt = escapeHtml(String(props.name ?? props.caption ?? ""));
      const caption = typeof props.caption === "string" && props.caption ? `<figcaption>${escapeHtml(props.caption)}</figcaption>` : "";
      return src ? `<figure><img src="${escapeHtml(src)}" alt="${alt}">${caption}</figure>` : alt ? `<p>[${alt}]</p>` : "";
    }
    case "video":
    case "audio":
    case "file": {
      const href = mediaHref(props.url, options);
      const name = escapeHtml(String(props.name || block.type));
      return href ? `<p><a href="${escapeHtml(href)}">${name}</a></p>` : `<p>[${name}]</p>`;
    }
    case "bookmark": {
      const href = safeHref(props.url);
      if (!href) return "";
      const title = escapeHtml(String(props.title || href));
      return `<p><a class="bookmark" href="${escapeHtml(href)}" rel="noopener noreferrer">${title}</a></p>`;
    }
    case "database": {
      const id = String(props.databaseId ?? "");
      if (!id) return "";
      const title = escapeHtml(options.pageTitle?.(id) ?? "Database");
      const href = options.pageHref?.(id) ?? null;
      return `<p>${href ? `<a href="${escapeHtml(href)}">${title}</a>` : title}</p>`;
    }
    // keeper-blocks: columns side by side, column by column when narrow (KB-2).
    case "columnList":
      return `<div class="columns">${children}</div>`;
    case "column":
      return `<div class="column">${children}</div>`;
    // KB-2: the headings of the blocks it is given (`headings` from the whole document).
    case "tableOfContents":
      return options.headings && options.headings.length > 0
        ? `<nav class="toc"><ul>${options.headings.map((h) => `<li class="toc-${h.level}">${escapeHtml(h.text)}</li>`).join("")}</ul></nav>`
        : "";
    // KB-3: the LaTeX source, as text.
    case "equation": {
      const latex = String(props.latex ?? "");
      return latex ? `<pre class="math"><code>${escapeHtml(latex)}</code></pre>` : "";
    }
    // KB-5: a link to what was embedded; no frame outside the app.
    case "embed": {
      const url = typeof props.url === "string" && embedFor(props.url) ? canonicalLink(props.url) : null;
      if (!url) return "";
      const target = embedFor(url)!;
      const title = escapeHtml(String(props.title || target.providerName));
      return `<p><a class="embed" href="${escapeHtml(url)}" rel="noopener noreferrer">${title}</a></p>`;
    }
    // KB-4: a synced block's content, when the caller gave it (access already checked).
    case "syncedBlock":
      return Array.isArray(block.syncedContent) && block.syncedContent.length > 0 ? `<div class="synced">${blocksToHtml(block.syncedContent, options)}</div>` : "";
    // KB-6: a button does something only in the app.
    case "button":
    // KQ-2: a piece draws the workspace's data, which whoever reads this may not see.
    case "piece":
      return "";
    case "paragraph":
    default:
      return content ? `<p>${inlineHtml(content, options)}</p>${children}` : children;
  }
}

function listItemHtml(block: MarkdownBlock, options: BlocksToHtmlOptions): string {
  const props = (block.props ?? {}) as Record<string, unknown>;
  const content = inlineHtml(Array.isArray(block.content) ? (block.content as MarkdownInlineContent[]) : [], options);
  const children = block.children && block.children.length > 0 ? blocksToHtml(block.children, options) : "";
  if (block.type === "checkListItem") {
    return `<li class="check"><input type="checkbox" disabled${props.checked ? " checked" : ""}> ${content}${children}</li>`;
  }
  if (block.type === "toggleListItem") return `<li><details><summary>${content}</summary>${children}</details></li>`;
  return `<li>${content}${children}</li>`;
}

/** The blocks as HTML: consecutive list items of one kind become one list. */
export function blocksToHtml(blocks: readonly MarkdownBlock[], options: BlocksToHtmlOptions = {}): string {
  // The table of contents lists the whole document's headings, found once at the top.
  if (!options.headings && blocks.some(function hasToc(b): boolean { return b.type === "tableOfContents" || (b.children ?? []).some(hasToc); })) {
    options = { ...options, headings: tocHeadings(blocks) };
  }
  let out = "";
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i]!;
    const tag = LIST_TAGS[block.type];
    if (tag) {
      let items = "";
      while (i < blocks.length && blocks[i]!.type === block.type) items += listItemHtml(blocks[i++]!, options);
      out += `<${tag}>${items}</${tag}>`;
      continue;
    }
    out += blockHtml(block, options);
    i++;
  }
  return out;
}

/** A standalone HTML document: the title as the h1, the blocks, and a small inline style. */
export function htmlDocument(title: string, body: string): string {
  const t = escapeHtml(title || "Untitled");
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#1f1f1f}img{max-width:100%}pre{background:#f5f5f4;padding:12px;overflow:auto;border-radius:6px}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 8px}aside.callout{background:#f5f5f4;padding:12px;border-radius:6px}li.check{list-style:none}blockquote{border-left:3px solid #ddd;margin:0;padding-left:12px;color:#555}.columns{display:flex;gap:24px;flex-wrap:wrap}.column{flex:1;min-width:200px}nav.toc ul{list-style:none;padding:0}.toc-2{padding-left:12px}.toc-3{padding-left:24px}</style>
</head><body><h1>${t}</h1>
${body}
</body></html>
`;
}
