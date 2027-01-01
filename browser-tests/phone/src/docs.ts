import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";

export interface Block {
  /** A heading's level; none is a paragraph. */
  level?: 1 | 2 | 3;
  text: string;
  /** Words after the text, linked to an address. */
  link?: { text: string; href: string };
}

const LINE = "The person sees one thing to do next, and nothing else moves. We tried it with eleven people, and nine went on without asking.";

/** Twelve headings, each with enough under it to scroll. */
export const LONG_PAGE: Block[] = Array.from({ length: 12 }, (_, i): Block[] => [
  { level: i % 3 === 0 ? 1 : 2, text: `Part ${i + 1}: ${["Who it is for", "What they do first", "What we saw"][i % 3]}` },
  { text: LINE },
  { text: LINE },
  { text: LINE },
]).flat();

export const SHORT_PAGE: Block[] = [{ text: "Three plans, and the middle one is the one most people pick." }, { text: LINE }];

/** A page's document as the server sends it: BlockNote's tree in one Yjs update, base64. */
export function docState(blocks: readonly Block[]): string {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  doc.getXmlFragment(PAGE_DOC_FRAGMENT).insert(0, [group]);
  group.insert(
    0,
    blocks.map((block, i) => {
      const box = new Y.XmlElement("blockContainer");
      box.setAttribute("id", `block-${i}`);
      const inner = new Y.XmlElement(block.level ? "heading" : "paragraph");
      const props = { backgroundColor: "default", textColor: "default", textAlignment: "left", ...(block.level ? { level: block.level, isToggleable: false } : {}) };
      for (const [name, value] of Object.entries(props)) inner.setAttribute(name, value as string);
      const words = new Y.XmlText(block.text);
      if (block.link) words.insert(block.text.length, block.link.text, { link: { href: block.link.href } });
      inner.insert(0, [words]);
      box.insert(0, [inner]);
      return box;
    }),
  );
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
}
