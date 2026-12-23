// Markdown with nothing in it that leads anywhere (keeper-chat design §4, §6):
// no link, no image, no HTML, no address a renderer would link by itself. What
// a model wrote after reading other people's pages goes through this before it
// is kept, so a page cannot make an answer carry the member's data out.
//
// It works on what a parser makes of the text, not on what the text looks
// like: escapes, entities and nesting are read as a renderer reads them. The
// source is edited in place, so everything else stays as it was written, and
// parsed again until nothing is left to take out.

import type { Nodes, Parents, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { assertSafeMarkdownInput } from "./markdown-guard.js";

/** What stands where an address was. */
export const LINK_LEFT_OUT = "(link left out)";

// Wider than what any renderer links: any scheme with `//`, `www.` wherever it
// is, `http:` and `mailto:` without slashes too, and an address that takes the
// page's own scheme (`//host.name`).
const ADDRESS_RE = /(?:[a-z][a-z0-9+.-]{0,20}:\/\/|www\.|(?:https?|ftp|mailto|xmpp):(?=\S)|(?<![^\s"'=(<])\/\/(?=[\w-]+\.))[^\s<>"'`)\]]*/gi;
const PASSES = 12;

/** Addresses in plain words taken out. An e-mail address stays: it is words, and leads to no page. */
export function withoutAddresses(text: string): string {
  return text.replace(ADDRESS_RE, LINK_LEFT_OUT);
}

/** Every ASCII mark that could mean something in Markdown, escaped. */
function literally(text: string): string {
  // Not a citation's brackets: `[3]` alone means nothing in Markdown.
  return text.replace(/[\\`*_{}[\]<>()#+!|~&$^]/g, "\\$&").replace(/\\\[(\d{1,5}(?:@[\d:]{1,9})?)\\\]/g, "[$1]");
}

/** Words as they are, their addresses out, meaning nothing in Markdown. */
function words(text: string): string {
  return literally(withoutAddresses(text)).replaceAll(literally(LINK_LEFT_OUT), LINK_LEFT_OUT);
}

// GFM's e-mail and address autolinks in plain text are made after parsing and
// carry no position. They are left as text here, and read as text below.
const extensions = gfmFromMarkdown().map((extension) => ({ ...extension, transforms: [] }));

function parse(markdown: string): Root {
  return fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: extensions });
}

interface Edit {
  from: number;
  to: number;
  text: string;
}

const EMAIL_RE = /^[^\s:/\\]+@[^\s:/\\]+$/;

function plainText(node: Nodes): string {
  if ("value" in node) return node.value;
  if ("alt" in node) return node.alt ?? "";
  return "children" in node ? (node.children as Nodes[]).map(plainText).join("") : "";
}

/** The outermost nodes that lead somewhere, as edits of the source. */
function editsOf(root: Root, source: string): Edit[] {
  const edits: Edit[] = [];
  const slice = (node: Nodes): [number, number] | null => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    return from === undefined || to === undefined ? null : [from, to];
  };
  const visit = (node: Nodes): void => {
    const at = slice(node);
    if (at) {
      const [from, to] = at;
      const whole = source.slice(from, to);
      switch (node.type) {
        case "image":
        case "imageReference":
          edits.push({ from, to, text: words(node.alt ?? "") });
          return;
        case "definition":
          edits.push({ from, to, text: "" });
          return;
        case "html":
          // A line break in a table is the one a model writes.
          if (/^<br\s{0,3}\/?>$/i.test(whole)) edits.push({ from, to, text: " " });
          else edits.push({ from, to, text: withoutAddresses(whole).replace(/&/g, "&amp;").replace(/</g, "&lt;") });
          return;
        case "link":
        case "linkReference": {
          const label = plainText(node);
          const bare = EMAIL_RE.test(label) ? label : withoutAddresses(label);
          // Its own words, marks and all, when they are not an address themselves.
          const first = node.children[0] && slice(node.children[0]);
          const last = node.children.length > 0 ? slice(node.children[node.children.length - 1]!) : null;
          const inner = bare === label && !whole.startsWith("<") && first && last ? source.slice(first[0], last[1]) : words(label);
          // A citation keeps its brackets.
          edits.push({ from, to, text: /^\d{1,5}(?:@[\d:]+)?$/.test(label) ? `[${label}]` : inner || LINK_LEFT_OUT });
          return;
        }
        case "code":
        case "inlineCode": {
          const text = withoutAddresses(whole);
          if (text !== whole) edits.push({ from, to, text });
          return;
        }
        case "text": {
          if (withoutAddresses(node.value) !== node.value) edits.push({ from, to, text: words(node.value) });
          return;
        }
        default:
      }
    }
    if ("children" in node) for (const child of (node as Parents).children) visit(child);
  };
  visit(root);
  // An e-mail address reads as a link to itself: nothing to change.
  return edits.filter((edit) => source.slice(edit.from, edit.to) !== edit.text).sort((a, b) => a.from - b.from);
}

export function withoutLinks(markdown: string): string {
  try {
    let source = markdown;
    for (let pass = 0; pass < PASSES; pass++) {
      assertSafeMarkdownInput(source);
      const edits = editsOf(parse(source), source);
      if (edits.length === 0) return source;
      let out = "";
      let at = 0;
      for (const edit of edits) {
        if (edit.from < at) continue;
        out += source.slice(at, edit.from) + edit.text;
        at = edit.to;
      }
      source = out + source.slice(at);
    }
  } catch {
    // Past the parser's limits: read as no Markdown at all.
  }
  return words(markdown);
}
