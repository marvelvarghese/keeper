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
const ADDRESS_RE = /(?:[a-z][a-z0-9+.-]{0,20}:\/\/|www\.|(?:https?|ftp|mailto|xmpp):(?=\S)|(?<![^\s"'=(<])\/\/(?=[\w-]+\.))[^\s<>"'`)\]“”‘’«»]*/gi;
const PASSES = 12;
// The parser takes time by the square of what it is given, for many texts and
// not only strange ones, so a long text goes to it in pieces. What is slow at a
// piece's length too is not given to it.
const PIECE = 4_000;
/** A block that cannot be cut, such as a table. */
const PIECE_MAX = 8_000;
/** A long text that has something in it a link could be made of is read whole, up to this. */
const WHOLE_MAX = 16_000;
const LINES_MAX = 1_000;
const MARKS_RE = /[[\]*_~<!`&\\]/g;
const MARKS_MAX = 4_000;
/** What may end a sentence after an address. */
const RUN_RE = /(?:[.,:;!?'"*_~)\]<]|&[a-z]*){200}/i;
/** Lists and quotes opened on one line. */
const OPENERS_RE = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))+/;
const OPENER_RE = />|[-*+]|\d+[.)]/g;
const OPENERS_MAX = 20;
/** Of those inside another, in all of a piece. */
const NESTED_MAX = 300;
const RULE_RE = /^(?:-+|\*+|_+)$/;

/** Addresses in plain words taken out. An e-mail address stays: it is words, and leads to no page. */
export function withoutAddresses(text: string): string {
  return text.replace(ADDRESS_RE, LINK_LEFT_OUT);
}

/** Every ASCII mark that could mean something in Markdown, escaped. */
function literally(text: string): string {
  // Not a citation's brackets: `[3]` alone means nothing in Markdown. `[3]:`
  // starts a definition, so there the colon is escaped.
  return text
    .replace(/[\\`*_{}[\]<>()#+!|~&$^]/g, "\\$&")
    .replace(/\\\[(\d{1,5}(?:@[\d:]{1,9})?)\\\](:?)/g, (_all, ref: string, colon: string) => `[${ref}]${colon && "\\:"}`);
}

/** Words as they are, their addresses out, meaning nothing in Markdown. */
function words(text: string): string {
  return literally(withoutAddresses(text)).replaceAll(literally(LINK_LEFT_OUT), LINK_LEFT_OUT);
}

// GFM's e-mail and address autolinks in plain text are made after parsing and
// carry no position. They are left as text here, and read as text below.
const extensions = gfmFromMarkdown().map((extension) => ({ ...extension, transforms: [] }));

/** Throws for what the parser would nest too deep in, or take seconds over. */
export function parse(markdown: string, max = PIECE_MAX + 100): Root {
  assertSafeMarkdownInput(markdown);
  if (markdown.length > max || (markdown.match(MARKS_RE)?.length ?? 0) > MARKS_MAX || RUN_RE.test(markdown)) throw new Error("too much to parse");
  const lines = markdown.split(/\r\n?|\n/);
  if (lines.length > LINES_MAX) throw new Error("too many lines");
  let nested = 0;
  for (const line of lines) {
    const openers = OPENERS_RE.exec(line)?.[0].match(OPENER_RE)?.length ?? 0;
    // `- - -` is a line across, however long.
    if (openers < 2 || RULE_RE.test(line.replace(/[ \t]/g, ""))) continue;
    nested += openers - 1;
    if (openers > OPENERS_MAX || nested > NESTED_MAX) throw new Error("nested too deep");
  }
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
          // `[Owner]: Sam` is one too. Its words stay, and define nothing.
          edits.push({ from, to, text: `${/^\[(?:\\[^]|[^\]\\])*\]/.exec(whole)?.[0] ?? words(node.label ?? "")}\\: ${words([node.url, node.title ?? ""].join(" ").trim())}` });
          return;
        case "footnoteDefinition":
          // It would count for the whole text, whatever piece it is in: a
          // call takes up what is between its brackets, a backtick too.
          edits.push({ from, to: from + 1, text: "\\[" });
          break;
        case "html":
          // A line break in a table is the one a model writes.
          if (/^<br\s{0,3}\/?>$/i.test(whole)) edits.push({ from, to, text: " " });
          else edits.push({ from, to, text: withoutAddresses(whole).replace(/&/g, "&amp;").replace(/</g, "&lt;") });
          return;
        case "link":
        case "linkReference": {
          const label = plainText(node);
          // `www.x@host` looks like one and is a web address: what it was read as decides.
          const email = EMAIL_RE.test(label) && (node.type !== "link" || node.url === `mailto:${label}`);
          const bare = email ? label : withoutAddresses(label);
          // Linked for what it says, though ADDRESS_RE sees nothing in it: `www.` alone.
          if (whole === label && bare === label && !email) {
            edits.push({ from, to, text: LINK_LEFT_OUT });
            return;
          }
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

function codeIn(root: Root): Array<[number, number]> {
  const code: Array<[number, number]> = [];
  const visit = (node: Nodes): void => {
    if (node.type === "code" || node.type === "inlineCode") {
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      if (from !== undefined && to !== undefined) code.push([from, to]);
    } else if ("children" in node) for (const child of (node as Parents).children) visit(child);
  };
  visit(root);
  return code;
}

function changed(source: string, code: ReadonlyArray<[number, number]>, change: (text: string) => string): string {
  let out = "";
  let at = 0;
  for (const [from, to] of code) {
    out += change(source.slice(at, from)) + source.slice(from, to);
    at = to;
  }
  return out + change(source.slice(at));
}

/** An item with something in it: an empty one does not end the paragraph before it. */
const ITEM_RE = /^[-*+] {1,4}(?!>|(?:[-*+]|\d{1,9}[.)])(?:\s|$))[^\s]/;
/** So does a number, unless what is before it is such a list. */
const NUMBERED_RE = /^\d{1,9}[.)] {1,4}(?!>|(?:[-*+]|\d{1,9}[.)])(?:\s|$))[^\s]/;
/** The marker of the item a text starts with, or "". */
const markerOf = (text: string): string => (ITEM_RE.test(text) || NUMBERED_RE.test(text) ? /^\S+ /.exec(text)![0] : "");

/**
 * A text in pieces of about PIECE characters that together are the text, cut
 * where a block ends: before a line at the margin that follows an empty one,
 * and before an item of a list. Not inside a fence, as far as can be told by
 * looking: `closed` makes sure.
 */
export function pieces(markdown: string): string[] {
  if (markdown.length <= PIECE) return [markdown];
  const out: string[] = [];
  let block = "";
  let fence = "";
  let empty = false;
  const keep = (): void => {
    const last = out.length - 1;
    if (last >= 0 && out[last]!.length + block.length <= PIECE) out[last] += block;
    else out.push(block);
    block = "";
  };
  for (const line of markdown.split(/(?<=\n)/)) {
    if (!fence && block && (empty ? /^\S/.test(line) : ITEM_RE.test(line) || (NUMBERED_RE.test(line) && NUMBERED_RE.test(block)))) keep();
    block += line;
    empty = line.trim() === "";
    const mark = /^[ \t]*(?:[-*+][ \t]+)?(```|~~~)/.exec(line)?.[1];
    if (mark) fence = fence ? (mark === fence ? "" : fence) : mark;
  }
  if (block) keep();
  return out;
}

/** One block of code at the margin, from its fence to the end of it: known without the parser, however long. */
function isFence(piece: string): boolean {
  const lines = piece.split("\n");
  const mark = /^(`{3,}|~{3,})[^`\r]*$/.exec(lines[0]!)?.[1];
  if (!mark || lines.length < 2 || piece.includes("\r")) return false;
  const closes = (line: string): boolean => {
    const end = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
    return end !== undefined && end[0] === mark[0] && end.length >= mark.length;
  };
  return lines.findIndex((line, i) => i > 0 && closes(line)) === lines.length - 1;
}

/** Without the spaces and line ends Markdown knows at its end. JavaScript's own would take more, and a fence with one of those after it is not closed. */
function trimmed(text: string): string {
  let end = text.length;
  while (end > 0 && " \t\n\r".includes(text[end - 1]!)) end -= 1;
  return text.slice(0, end);
}

/** Whether what comes after `text` starts a block of its own, whatever is in `text`. */
function closed(text: string, next: string): boolean {
  if (isFence(trimmed(text))) return true;
  try {
    const marker = markerOf(next);
    const last = parse(`${text}${marker}zz`).children.at(-1);
    const block = last?.type === "list" ? last.children.at(-1) : last;
    return last?.type === (marker ? "list" : "paragraph") && block?.position?.start.offset === text.length;
  } catch {
    return false;
  }
}

/** `markdown` with `change` made to all of it but its code, where nothing is a citation. */
export function outsideCode(markdown: string, change: (text: string) => string): string {
  return pieces(markdown)
    .map((piece) => {
      try {
        return changed(piece, codeIn(parse(piece)), change);
      } catch {
        // Read as no Markdown, as below: then none of it is code.
        return change(piece);
      }
    })
    .join("");
}

type Change = (text: string) => string;

/** One piece as plain words. */
function flat(piece: string, change: Change): string {
  let text = piece;
  for (let pass = 0; pass < PASSES; pass++) {
    const next = change(text);
    if (next === text) return words(text);
    text = next;
  }
  return words(text.replace(/[[\]]/g, ""));
}

/** One piece with its Markdown kept, or null when it is past what is parsed. */
function clean(piece: string, change: Change): string | null {
  if (piece.length > PIECE_MAX && isFence(trimmed(piece))) return withoutAddresses(piece);
  try {
    let source = piece;
    for (let pass = 0; pass < PASSES; pass++) {
      const root = parse(source);
      // First, so that an address it puts together goes whole.
      const next = changed(source, codeIn(root), change);
      if (next !== source) {
        source = next;
        continue;
      }
      const edits = editsOf(root, source);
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
    // Past the parser's limits.
  }
  return null;
}

// What every link, image, definition and tag is made of, exactly as it has to
// stand in the text, and an entity, which could spell one.
const MADE_OF_RE = /\](?=[(:])|<(?=[^\s<>]*@|[a-z/!?])|&(?=[#a-z])/gi;
const SPELLED_RE = /(?:(?:https?|ftp)\\?:\\?\/\\?\/|www\\?\.|(?:mailto|xmpp)\\?:)\S*/gi;

/**
 * A text put together from pieces, sure to lead nowhere. How it was cut does not
 * count here: a text with none of the above in it has no link however it is
 * read. One that has (in code, say) is read whole, and when that cannot be done
 * or finds something, they are taken apart with a space.
 */
function sure(text: string): string {
  if (text.search(MADE_OF_RE) < 0 && text.search(SPELLED_RE) < 0) return text;
  try {
    if (editsOf(parse(text, WHOLE_MAX), text).length === 0) return text;
  } catch {
    // Too much to read whole.
  }
  return text.replace(SPELLED_RE, LINK_LEFT_OUT).replace(MADE_OF_RE, "$& ");
}

/**
 * `markdown` with nothing in it that leads anywhere. `change` is made to what
 * is not code, again whenever that shows more: what it takes out can put a link
 * together, and a link taken out can turn code into words. It has to leave what
 * it wrote itself.
 */
export function withoutLinks(markdown: string, change: Change = (text) => text): string {
  // The parser leaves this one out at the start, and then no position is right.
  const all = pieces(markdown.replaceAll("\uFEFF", ""));
  let out = "";
  // Whether an item may follow without an empty line between.
  let open = false;
  for (const [i, piece] of all.entries()) {
    const body = all.length > 1 ? trimmed(piece) : piece;
    const space = piece.slice(body.length);
    const next = all[i + 1];
    let text = clean(body, change);
    // Each piece was read alone, so none should run on into the next, nor go on
    // from the one before: then the whole reads as its pieces do. (That keeps
    // an answer as it was meant; `sure` is what keeps links out.)
    if (text !== null && next !== undefined && !closed(text + space, next)) text = null;
    if (text !== null && i > 0 && /^\s/.test(text)) text = null;
    const plain = text === null;
    text ??= i > 0 ? flat(body, change).trimStart() : flat(body, change);
    if (i > 0 && !(open && markerOf(text) !== "" && markerOf(text) === markerOf(piece)) && !/\n[ \t\r]*\n[ \t\r]*$/.test(out.slice(-1_000))) out += "\n";
    open = !plain;
    out += text + space;
  }
  return all.length > 1 ? sure(out) : out;
}
