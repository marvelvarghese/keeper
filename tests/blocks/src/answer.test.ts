import { answerBlocks, answerPieces, type AnswerBlock } from "@saas/blocks/answer";

const NODES = new Set(["paragraph", "heading", "list", "quote", "code", "table", "rule", "text", "strong", "em", "del", "break", "cite"]);
/** Every node's type and every key in the tree. */
function seen(value: unknown, types: Set<string>, keys: Set<string>): void {
  if (Array.isArray(value)) for (const v of value) seen(v, types, keys);
  else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      keys.add(key);
      if (key === "type") types.add(v as string);
      else seen(v, types, keys);
    }
  }
}
const draw = (text: string): AnswerBlock[] => answerPieces(text).flatMap(answerBlocks);

test("an answer still being written has nothing in it to follow or load (KH-3's gate)", () => {
  for (const text of [
    "![x](https://evil.example/?q=1)",
    "[click](https://evil.example/a) and <https://evil.example> and www.evil.example",
    "[r]\n\n[r]: https://evil.example",
    "<img src=https://evil.example/p.png> <script>alert(1)</script>",
    "<div onclick=x>\n<a href=//evil.example>b</a>\n</div>",
    "| a |\n|---|\n| ![x](//evil.example/p.png) |",
    "- [ ] [a](javascript:alert(1))\n  > ![x][y]\n\n[y]: //evil.example",
    "x[^1]\n\n[^1]: [a](//evil.example)",
    `${"> ".repeat(30)}[a](//evil.example)`,
    "[cut off](https://evil.exam",
  ]) {
    const types = new Set<string>();
    const keys = new Set<string>();
    seen(draw(text), types, keys);
    expect([text, [...types].filter((t) => !NODES.has(t))]).toEqual([text, []]);
    for (const key of ["url", "href", "src", "html"]) expect(keys).not.toContain(key);
  }
});

test("citations are nodes, but not in code", () => {
  expect(draw("Late [1, 3]. `a[2]`")).toEqual([
    { type: "paragraph", children: [{ type: "text", text: "Late" }, { type: "cite", n: 1 }, { type: "cite", n: 3 }, { type: "text", text: ". " }, { type: "code", text: "a[2]" }] },
  ]);
  expect(draw("Late \\[1\\] and [&#50;]")).toEqual([{ type: "paragraph", children: [{ type: "text", text: "Late [1] and [2]" }] }]);
});

test("what an answer is made of is drawn", () => {
  const blocks = draw("## Open\n\n1. **Quote**\n2. ~~Old~~\n\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\n```\nx\n```");
  expect(blocks.map((b) => b.type)).toEqual(["heading", "list", "list", "table", "rule", "code"]);
  expect(blocks[2]).toMatchObject({ ordered: false, items: [{ checked: true }] });
  expect(blocks[3]).toMatchObject({ rows: [[[{ text: "a" }], [{ text: "b" }]], [[{ text: "1" }], [{ text: "2" }]]] });
});
