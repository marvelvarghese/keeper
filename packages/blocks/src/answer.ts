// A chat answer as the app draws it (keeper-chat KH-3). A closed set of nodes
// with no link, no image and no HTML among them: whatever the text says, what
// is drawn from it can lead nowhere and load nothing. The one thing that can be
// opened is a citation, by its number, and only the answer's own sources say
// what a number is. So the text of an answer still being written, which has not
// been through `withoutLinks`, is safe to draw as well.

import type { Nodes, PhrasingContent, RootContent } from "mdast";
import { CHAT_CITATION_RE } from "@saas/contracts/chat";
import { parse, pieces } from "./unlinked.js";

export type AnswerInline =
  | { type: "text"; text: string }
  | { type: "strong" | "em" | "del"; children: AnswerInline[] }
  | { type: "code"; text: string }
  | { type: "break" }
  | { type: "cite"; n: number };

export type AnswerBlock =
  | { type: "paragraph"; children: AnswerInline[] }
  | { type: "heading"; level: number; children: AnswerInline[] }
  | { type: "list"; ordered: boolean; start: number; items: Array<{ checked: boolean | null; children: AnswerBlock[] }> }
  | { type: "quote"; children: AnswerBlock[] }
  | { type: "code"; text: string }
  | { type: "table"; rows: AnswerInline[][][] }
  | { type: "rule" };

/**
 * Text with its citations as nodes: `[1, 3]` is two. The space before one is its
 * own to draw. `raw` is how the text was written: `\[2\]` is words, not one.
 */
function words(text: string, raw: string): AnswerInline[] {
  const out: AnswerInline[] = [];
  let at = 0;
  for (const match of text.matchAll(CHAT_CITATION_RE)) {
    if (!raw.includes(match[0])) continue;
    if (match.index > at) out.push({ type: "text", text: text.slice(at, match.index).replace(/ $/, "") });
    for (const ref of match[1]!.split(",")) out.push({ type: "cite", n: Number.parseInt(ref, 10) });
    at = match.index + match[0].length;
  }
  if (at < text.length) out.push({ type: "text", text: text.slice(at) });
  return out;
}

function inline(nodes: readonly PhrasingContent[], source: string): AnswerInline[] {
  return nodes.flatMap((node): AnswerInline[] => {
    switch (node.type) {
      case "text":
        return words(node.value, source.slice(node.position?.start.offset, node.position?.end.offset));
      case "strong":
        return [{ type: "strong", children: inline(node.children, source) }];
      case "emphasis":
        return [{ type: "em", children: inline(node.children, source) }];
      case "delete":
        return [{ type: "del", children: inline(node.children, source) }];
      case "inlineCode":
        return [{ type: "code", text: node.value }];
      case "break":
        return [{ type: "break" }];
      // A link is its words, an image its description.
      case "link":
      case "linkReference":
        return inline(node.children, source);
      case "image":
      case "imageReference":
        return node.alt ? [{ type: "text", text: node.alt }] : [];
      case "html":
        return [{ type: "text", text: node.value }];
      default:
        return [];
    }
  });
}

function blocks(nodes: readonly RootContent[], source: string): AnswerBlock[] {
  return nodes.flatMap((node): AnswerBlock[] => {
    switch (node.type) {
      case "paragraph":
        return [{ type: "paragraph", children: inline(node.children, source) }];
      case "heading":
        return [{ type: "heading", level: node.depth, children: inline(node.children, source) }];
      case "list":
        return [
          {
            type: "list",
            ordered: node.ordered === true,
            start: node.start ?? 1,
            items: node.children.map((item) => ({ checked: item.checked ?? null, children: blocks(item.children, source) })),
          },
        ];
      case "blockquote":
      case "footnoteDefinition":
        return [{ type: "quote", children: blocks(node.children, source) }];
      case "code":
        return [{ type: "code", text: node.value }];
      case "table":
        return [{ type: "table", rows: node.children.map((row) => row.children.map((c) => inline(c.children, source))) }];
      case "thematicBreak":
        return [{ type: "rule" }];
      case "html":
        return [{ type: "paragraph", children: [{ type: "text", text: (node as Extract<Nodes, { type: "html" }>).value }] }];
      default:
        return [];
    }
  });
}

/** The pieces an answer is drawn in: while it is written only the last ones change. */
export function answerPieces(text: string): string[] {
  return pieces(text);
}

/** One piece as blocks. What is past the parser's limits is drawn as it is written. */
export function answerBlocks(piece: string): AnswerBlock[] {
  try {
    return blocks(parse(piece).children, piece);
  } catch {
    return [{ type: "paragraph", children: words(piece, piece) }];
  }
}
