import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { sketchOf } from "@web-console-next/lib/page-sketch";

type B = { type: string; text?: string; attrs?: Record<string, unknown>; kids?: B[] };

function state(blocks: B[]): Uint8Array {
  const doc = new Y.Doc();
  let n = 0;
  const group = (list: B[]): Y.XmlElement => {
    const g = new Y.XmlElement("blockGroup");
    g.insert(
      0,
      list.map((b) => {
        const box = new Y.XmlElement("blockContainer");
        box.setAttribute("id", `b${n++}`);
        const inner = new Y.XmlElement(b.type);
        for (const [k, v] of Object.entries(b.attrs ?? {})) inner.setAttribute(k, v as string);
        if (b.text) inner.insert(0, [new Y.XmlText(b.text)]);
        box.insert(0, b.kids ? [inner, group(b.kids)] : [inner]);
        return box;
      }),
    );
    return g;
  };
  doc.getXmlFragment(PAGE_DOC_FRAGMENT).insert(0, [group(blocks)]);
  return Y.encodeStateAsUpdate(doc);
}

describe("a page's words without the editor (KL-3)", () => {
  it("reads headings, text, lists and what lies under them, in order", () => {
    const lines = sketchOf(
      state([
        { type: "heading", text: "Plan", attrs: { level: 2 } },
        { type: "paragraph", text: "First,  the\nroom." },
        { type: "paragraph" },
        { type: "bulletListItem", text: "Chairs", kids: [{ type: "checkListItem", text: "Count them", attrs: { checked: true } }] },
        { type: "image", attrs: { url: "x" } },
      ]),
    );
    expect(lines.map((l) => [l.kind, l.text, l.level, l.depth, l.done])).toEqual([
      ["heading", "Plan", 2, 0, false],
      ["text", "First, the room.", 0, 0, false],
      ["bullet", "Chairs", 0, 0, false],
      ["todo", "Count them", 0, 1, true],
      ["other", "Picture", 0, 0, false],
    ]);
    expect(lines[0]!.id).toBe("b0");
  });

  it("stops at the limit, and has nothing for a document it cannot read", () => {
    expect(sketchOf(state(Array.from({ length: 9 }, (_, i) => ({ type: "paragraph", text: `Line ${i}` }))), 4)).toHaveLength(4);
    expect(sketchOf(new Uint8Array([9, 9, 9]))).toEqual([]);
    expect(sketchOf(new Uint8Array())).toEqual([]);
  });
});
