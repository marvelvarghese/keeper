// A page's HTML as the Markdown Keeper takes. What a site wrote is only ever
// text: nothing in it may become one of Keeper's own blocks, or a formula.

import TurndownService from "turndown";

const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", hr: "---" });
const escape = service.escape.bind(service);
service.escape = (text) => escape(text).replace(/[<$]/g, "\\$&");
service.remove(["script", "style", "noscript", "iframe", "object", "form", "button", "input", "select", "textarea"] as (keyof HTMLElementTagNameMap)[]);

service.addRule("strikethrough", { filter: ["del", "s"], replacement: (content) => (content.trim() ? `~~${content}~~` : content) });

// Every <pre> is set aside by `takeCode`, and only its number goes through here.
service.addRule("pre", { filter: "pre", replacement: (_, node) => `\n\n${node.textContent}\n\n` });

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

/** Around the number of a piece of code: a private character, which `squeeze` takes out of the page's own text. */
const MARK = "\ue000";
const CODE_RE = new RegExp(`^(.*)${MARK}(\\d+)${MARK}$`, "gm");

/**
 * Takes the code out, as finished Markdown. The library knows only a <pre>
 * with a <code> in it, and takes the square of the length of any run of spaces
 * it sees.
 */
function takeCode(root: Element): string[] {
  return [...root.querySelectorAll("pre")].map((pre, i) => {
    for (const br of pre.querySelectorAll("br")) br.replaceWith("\n");
    const text = (pre.textContent ?? "").replace(/\u00a0/g, " ").replace(/^\n|\n$/g, "");
    const classes = [pre.querySelector("code"), pre, pre.parentElement].map((el) => el?.className ?? "").join(" ");
    const language = /(?:^|\s)(?:lang(?:uage)?|highlight-source)-([\w+#.-]+)/.exec(classes)?.[1] ?? "";
    // Longer than any in the code, which would end it.
    const fence = "`".repeat([...text.matchAll(/`+/g)].reduce((most, m) => Math.max(most, m[0].length + 1), 3));
    if (text.trim()) pre.textContent = `${MARK}${i}${MARK}`;
    else pre.remove();
    return `${fence}${language}\n${text}\n${fence}`;
  });
}

/** Each piece where its number is, in the list or quote that is around it. */
function putCode(markdown: string, code: string[]): string {
  return markdown.replace(CODE_RE, (_, before: string, i: string) => before + code[Number(i)]!.replace(/\n/g, `\n${before.replace(/[^>\s]/g, " ")}`));
}

/** Runs of spaces as one, for the same reason: the library itself does so for all but the non-breaking. */
function squeeze(root: Element): void {
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* text */);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.localName === "pre") continue;
    node.data = node.data.replaceAll(MARK, "").replace(/\s{2,}/g, (run) => (run.includes("\u00a0") ? "\u00a0" : " "));
  }
}

// A line that says "[button: …]" or "[toc]" is one of Keeper's blocks however it is escaped,
// so a word joiner, which nobody sees, breaks it up. Looked for in the finished text: a page
// can spell one over several elements.
const MARKER_RE = /^((?:[ \t>*+-]|\d+\.)*\\?\[)(?=(?:button:|toc\\?\]))/gim;

/** `root` is changed: pass a copy, in a document that runs nothing. */
export function toMarkdown(root: Element, base: string): string {
  absolute(root, base);
  const code = takeCode(root);
  squeeze(root);
  return putCode(service.turndown(root as HTMLElement).trim().replace(MARKER_RE, "$1\u2060"), code);
}
