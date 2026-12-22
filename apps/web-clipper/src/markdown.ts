// A page's HTML as the Markdown Keeper takes. What a site wrote is only ever
// text: nothing in it may become one of Keeper's own blocks, or a formula.

import TurndownService from "turndown";

const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", hr: "---" });
const escape = service.escape.bind(service);
// A line that says "[button: …]" is one however it is escaped, so a word joiner, which nobody sees, breaks it up.
service.escape = (text) => escape(text.replace(/\[button:/g, "[button\u2060:")).replace(/[<$]/g, "\\$&");
service.remove(["script", "style", "noscript", "iframe", "object", "form", "button", "input", "select", "textarea"] as (keyof HTMLElementTagNameMap)[]);

service.addRule("strikethrough", { filter: ["del", "s"], replacement: (content) => (content.trim() ? `~~${content}~~` : content) });

const cellText = (cell: Element) => service.turndown(cell.innerHTML).replace(/\s*\n\s*/g, " ").replace(/(?<!\\)\|/g, "\\|").trim();
service.addRule("table", {
  filter: "table",
  replacement: (content, node) => {
    const table = node as HTMLTableElement;
    const rows = [...table.querySelectorAll("tr")].map((row) => [...row.children].map((c) => ({ text: cellText(c), wide: Number(c.getAttribute("colspan")) || 1 })));
    const width = Math.max(0, ...rows.map((r) => r.length));
    // One column, or one inside another: it is only there for the layout.
    if (width < 2 || table.querySelector("table")) return `\n\n${content}\n\n`;
    const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
    const [head, ...body] = rows.map((r) => r.map((c) => c.text));
    return `\n\n${[line(head!), `|${" --- |".repeat(width)}`, ...body.map(line)].join("\n")}\n\n`;
  },
});

/** Links and images as whole addresses, and only those that can be opened from anywhere. */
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
  }
  for (const img of root.querySelectorAll("img")) {
    const src = whole(img.getAttribute("src") ?? "", /^https?:$/);
    if (src && img.getAttribute("src")) img.setAttribute("src", src);
    else img.remove();
  }
}

/** `root` is changed: pass a copy, in a document that runs nothing. */
export function toMarkdown(root: Element, base: string): string {
  absolute(root, base);
  return service.turndown(root as HTMLElement).trim();
}
