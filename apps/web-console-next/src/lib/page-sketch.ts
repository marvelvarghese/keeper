/**
 * A page's words as plain lines, read from its document without the editor
 * (keeper-desktop KL-3): the small sheets on Home, and the page beside the
 * results of a search. What has no words here (a picture, a diagram, a
 * database) is a line that says what it is.
 */

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";

export type SketchKind = "heading" | "text" | "bullet" | "number" | "todo" | "quote" | "callout" | "code" | "other";

export interface SketchLine {
  /** The block's id, for `#block-…`. */
  id: string;
  kind: SketchKind;
  text: string;
  /** A heading's level; 0 otherwise. */
  level: number;
  /** How deep it lies under other blocks. */
  depth: number;
  /** A to-do's tick. */
  done: boolean;
}

const KINDS: Record<string, SketchKind> = {
  heading: "heading",
  paragraph: "text",
  bulletListItem: "bullet",
  toggleListItem: "bullet",
  numberedListItem: "number",
  checkListItem: "todo",
  quote: "quote",
  callout: "callout",
  codeBlock: "code",
};

/** What a block without words is called. */
const NAMES: Record<string, string> = {
  image: "Picture",
  video: "Video",
  audio: "Sound",
  file: "File",
  bookmark: "Link",
  embed: "Embed",
  database: "Database",
  equation: "Equation",
  table: "Table",
};

/** The words of an element, its inline blocks (a mention, a date) included by their own text only. */
function wordsOf(node: Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) {
    return (node.toDelta() as Array<{ insert?: unknown }>).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("");
  }
  return node
    .toArray()
    .map((child) => (child instanceof Y.XmlElement || child instanceof Y.XmlText ? wordsOf(child) : ""))
    .join("");
}

/** At most `limit` lines of the document in `state`, in reading order. Empty lines are left out. */
export function sketchOf(state: Uint8Array, limit = 400): SketchLine[] {
  const doc = new Y.Doc();
  const lines: SketchLine[] = [];
  try {
    Y.applyUpdate(doc, state);
    const walk = (node: Y.XmlFragment, depth: number) => {
      for (const child of node.toArray()) {
        if (lines.length >= limit) return;
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.nodeName !== "blockContainer") {
          // A group, or columns: what is in them, at the same depth.
          walk(child, depth);
          continue;
        }
        const id = child.getAttribute("id") ?? "";
        for (const part of child.toArray()) {
          if (!(part instanceof Y.XmlElement)) continue;
          if (part.nodeName === "blockGroup") {
            walk(part, depth + 1);
            continue;
          }
          const text = wordsOf(part).replace(/\s+/g, " ").trim();
          const kind = KINDS[part.nodeName] ?? "other";
          const shown = text || (kind === "other" ? (NAMES[part.nodeName] ?? "") : "");
          if (!shown || lines.length >= limit) continue;
          lines.push({
            id,
            kind,
            text: shown,
            level: kind === "heading" ? Number(part.getAttribute("level") ?? 1) || 1 : 0,
            depth,
            done: kind === "todo" && String(part.getAttribute("checked")) === "true",
          });
        }
      }
    };
    walk(doc.getXmlFragment(PAGE_DOC_FRAGMENT), 0);
  } catch {
    // A document this version cannot read has no sketch.
    return [];
  } finally {
    doc.destroy();
  }
  return lines;
}
