// Slides in the notes (KY-2, design §2). The model is given each as a numbered
// picture and places one by writing its number, `[[slide 3]]`. The server
// turns that into an image block of the page's own file. A number it did not
// give is dropped. And as a slide can say anything to the model, the notes
// load nothing from an address the model wrote, and link to none that is not
// in what it was given as text: the member's notes or the transcript. Its
// words stay, so nothing is lost but the link.

import type { MarkdownBlock } from "@saas/blocks/markdown";
import { FILE_URL_PREFIX } from "@saas/contracts/pages";
import { formatOffset } from "../llm/prompt.js";

export interface PlacedSlide {
  number: number;
  /** `file_…` */
  fileId: string;
  atMs: number;
}

const MARK_RE = /\s*\[\[\s*slide\s+(\d{1,3})\s*\]\]/gi;
/** Blocks that load something from an address by being shown, or are made to. */
const LOADS: ReadonlySet<string> = new Set(["image", "video", "audio", "file", "embed", "bookmark"]);
/** Blocks that are nothing once their words are gone. */
const WORDS_ONLY: ReadonlySet<string> = new Set(["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote"]);

/** The notes without the marks: for what reads their words. */
export function withoutMarks(markdown: string): string {
  return markdown.replace(MARK_RE, "");
}

type Content = MarkdownBlock["content"];

function wordsOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(wordsOf).join("");
  if (content && typeof content === "object") return wordsOf((content as { text?: unknown }).text ?? (content as { content?: unknown }).content);
  return "";
}

/** The marks taken out of inline content, a table's cells included, and links to nowhere known made plain. */
function cleanContent(content: unknown, named: number[], mayLink: (href: string) => boolean): unknown {
  if (typeof content === "string") {
    return content.replace(MARK_RE, (_all, n: string) => {
      named.push(Number(n));
      return "";
    });
  }
  if (Array.isArray(content)) {
    return content.flatMap((item: unknown) => {
      const link = item as { type?: unknown; href?: unknown; content?: unknown } | null;
      if (link?.type === "link" && typeof link.href === "string" && !link.href.startsWith("#") && !mayLink(link.href)) return cleanContent(link.content, named, mayLink) as unknown[];
      return [cleanContent(item, named, mayLink)];
    });
  }
  if (content && typeof content === "object") {
    return Object.fromEntries(Object.entries(content).map(([k, v]) => [k, k === "text" || k === "content" || k === "rows" || k === "cells" ? cleanContent(v, named, mayLink) : v]));
  }
  return content;
}

/** What a block that loads says of itself, as words; null for a picture, which has none worth keeping. */
function asWords(block: MarkdownBlock): MarkdownBlock | null {
  const { url, name } = (block.props ?? {}) as { url?: unknown; name?: unknown };
  const text = [name, url].find((t): t is string => typeof t === "string" && t.length > 0 && !t.startsWith(FILE_URL_PREFIX));
  if (block.type === "image" || !text) return null;
  return { type: "paragraph", props: {}, content: [{ type: "text", text, styles: {} }] as Content, children: [] } as unknown as MarkdownBlock;
}

/** A block without marks, loads and unknown links, all the way down; null when that leaves nothing of it. */
function cleanBlock(block: MarkdownBlock, named: number[], mayLink: (href: string) => boolean): MarkdownBlock | null {
  if (LOADS.has(block.type)) return asWords(block);
  const before = named.length;
  const content = cleanContent(block.content, named, mayLink) as Content;
  const own = named.length > before;
  const children = (block.children ?? []).flatMap((child) => cleanBlock(child, named, mayLink) ?? []);
  if (own && WORDS_ONLY.has(block.type) && wordsOf(content).trim().length === 0 && children.length === 0) return null;
  return { ...block, ...(content !== undefined ? { content } : {}), ...(block.children ? { children } : {}) };
}

export function countBlocks(blocks: readonly MarkdownBlock[]): number {
  return blocks.reduce((n, b) => n + 1 + (Array.isArray(b.children) ? countBlocks(b.children) : 0), 0);
}

function slideBlock(slide: PlacedSlide): MarkdownBlock {
  const at = formatOffset(slide.atMs).slice(1, -1);
  return { type: "image", props: { url: `${FILE_URL_PREFIX}${slide.fileId}`, name: `Slide ${at.replace(":", "-")}.webp`, caption: `Slide at ${at}` }, children: [] } as unknown as MarkdownBlock;
}

/**
 * The model's blocks with each slide it named after the block that names it,
 * once, and at most `room` of them; after the whole of a numbered list, which
 * would start again. `write` is what else is done to its own blocks (their
 * colour): not to ours.
 */
export function placeSlides(
  blocks: readonly MarkdownBlock[],
  slides: readonly PlacedSlide[],
  room: number,
  write: (blocks: MarkdownBlock[]) => MarkdownBlock[],
  mayLink: (href: string) => boolean = () => false,
): MarkdownBlock[] {
  const left = new Map(slides.map((slide) => [slide.number, slide]));
  const out: MarkdownBlock[] = [];
  let named: number[] = [];
  blocks.forEach((block, i) => {
    const words = cleanBlock(block, named, mayLink);
    if (words) out.push(...write([words]));
    if (block.type === "numberedListItem" && blocks[i + 1]?.type === "numberedListItem") return;
    for (const number of named) {
      const slide = left.get(number);
      if (!slide || room <= 0) continue;
      left.delete(number);
      room -= 1;
      out.push(slideBlock(slide));
    }
    named = [];
  });
  return out;
}
