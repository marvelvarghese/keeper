// A page's HTML as the Markdown Keeper takes. What a site wrote is only ever
// text: nothing in it may become one of Keeper's own blocks, or a formula.

import TurndownService from "turndown";

const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", hr: "---" });
const escape = service.escape.bind(service);
service.escape = (text) => escape(text).replace(/[<$]/g, "\\$&");
service.remove(["script", "style", "noscript", "iframe", "object", "form", "button", "input", "select", "textarea"] as (keyof HTMLElementTagNameMap)[]);

service.addRule("strikethrough", { filter: ["del", "s"], replacement: (content) => (content.trim() ? `~~${content}~~` : content) });

// Every <pre>, and its text as it stands: the library knows only one with a <code> in it.
service.addRule("pre", {
  filter: "pre",
  replacement: (_, node) => {
    const pre = node as HTMLElement;
    for (const br of pre.querySelectorAll("br")) br.replaceWith("\n");
    const text = (pre.textContent ?? "").replace(/^\n|\n$/g, "");
    if (!text.trim()) return "";
    const classes = [pre.querySelector("code"), pre, pre.parentElement].map((el) => el?.className ?? "").join(" ");
    const language = /(?:^|\s)(?:lang(?:uage)?|highlight-source)-([\w+#.-]+)/.exec(classes)?.[1] ?? "";
    // Longer than any in the code, which would end it.
    const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    return `\n\n${fence}${language}\n${text}\n${fence}\n\n`;
  },
});

const cellText = (cell: Element) =>
  service
    .turndown(cell.innerHTML)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\|/g, "\\|");
service.addRule("table", {
  filter: "table",
  replacement: (content, node) => {
    const table = node as HTMLTableElement;
    // With one inside it, or code, it is only there for the layout. Asked first: making the
    // cells would make those inside again, and again at every level.
    if (table.querySelector("table, pre")) return `\n\n${content}\n\n`;
    const rows = [...table.querySelectorAll("tr")].map((row) => [...row.children].map(cellText));
    const width = Math.max(0, ...rows.map((r) => r.length));
    if (width < 2) return `\n\n${content}\n\n`;
    const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
    const [head, ...body] = rows;
    return `\n\n${[line(head!), `|${" --- |".repeat(width)}`, ...body.map(line)].join("\n")}\n\n`;
  },
});

/**
 * Links and images as whole addresses, and only those that can be opened from
 * anywhere. Their attributes go into the Markdown as they are, so a title is
 * left out and a description is escaped here.
 */
function absolute(root: Element, base: string): void {
  const whole = (value: string, schemes: RegExp): string | null => {
    try {
      const url = new URL(value, base);
      return schemes.test(url.protocol) ? url.href.replace(/\(/g, "%28").replace(/\)/g, "%29") : null;
    } catch {
      return null;
    }
  };
  for (const a of root.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href")!.startsWith("#") ? null : whole(a.getAttribute("href")!, /^(https?|mailto):$/);
    if (href) a.setAttribute("href", href);
    else a.removeAttribute("href");
    a.removeAttribute("title");
  }
  for (const img of root.querySelectorAll("img")) {
    const src = whole(img.getAttribute("src") ?? "", /^https?:$/);
    if (src && img.getAttribute("src")) img.setAttribute("src", src);
    else img.remove();
    img.setAttribute("alt", service.escape((img.getAttribute("alt") ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, 500)));
    img.removeAttribute("title");
  }
}

// A line that says "[button: …]" or "[toc]" is one of Keeper's blocks however it is escaped,
// so a word joiner, which nobody sees, breaks it up. Looked for in the finished text: a page
// can spell one over several elements.
const MARKER_RE = /^((?:[ \t>*+-]|\d+\.)*\\?\[)(?=(?:button:|toc\\?\]))/gim;

/** `root` is changed: pass a copy, in a document that runs nothing. */
export function toMarkdown(root: Element, base: string): string {
  absolute(root, base);
  return service.turndown(root as HTMLElement).trim().replace(MARKER_RE, "$1\u2060");
}
