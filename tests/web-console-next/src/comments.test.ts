// KC-7: comments as the page shows them (lib/comments.ts).

import type { PublicCommentThread } from "@saas/contracts/pages";
import { bodyParts, inDocumentOrder, insertMention, mentionQueryAt, openCountsByBlock } from "@/lib/comments";

function thread(id: string, blockId: string, resolved = false): PublicCommentThread {
  return { id, blockId, resolvedAt: resolved ? "2026-12-22T10:00:00Z" : null, resolvedBy: null, commentCount: 1, comments: [] };
}

describe("openCountsByBlock", () => {
  test("counts open threads per block; resolved ones leave the margin", () => {
    const counts = openCountsByBlock([thread("t1", "a"), thread("t2", "a"), thread("t3", "b", true), thread("t4", "c")]);
    expect([...counts]).toEqual([
      ["a", 2],
      ["c", 1],
    ]);
  });
});

describe("inDocumentOrder", () => {
  test("follows the blocks' order; threads on deleted blocks come last, marked", () => {
    const ordered = inDocumentOrder([thread("t1", "gone"), thread("t2", "c"), thread("t3", "a")], ["a", "b", "c"]);
    expect(ordered.map((o) => [o.thread.id, o.onDeletedBlock])).toEqual([
      ["t3", false],
      ["t2", false],
      ["t1", true],
    ]);
  });
});

describe("bodyParts", () => {
  test("splits people and page mentions out of the text", () => {
    const ada = "usr_" + "a".repeat(32);
    const page = "pg_" + "b".repeat(32);
    expect(bodyParts(`Ask @[${ada}] about @[${page}] today`, new Map([[ada, "Ada"]]))).toEqual([
      { kind: "text", text: "Ask " },
      { kind: "person", userId: ada, name: "Ada" },
      { kind: "text", text: " about " },
      { kind: "page", pageId: page },
      { kind: "text", text: " today" },
    ]);
  });

  test("leaves anything that is not a mention as text, and names an unknown person 'someone'", () => {
    expect(bodyParts("@[usr_short] plain", new Map())).toEqual([{ kind: "text", text: "@[usr_short] plain" }]);
    const ghost = "usr_" + "c".repeat(32);
    expect(bodyParts(`@[${ghost}]`, new Map())).toEqual([{ kind: "person", userId: ghost, name: "someone" }]);
  });
});

describe("mentionQueryAt / insertMention (KC-8)", () => {
  test("finds an @ being typed at the caret, and not one inside a word", () => {
    expect(mentionQueryAt("Ask @ad", 7)).toEqual({ start: 4, query: "ad" });
    expect(mentionQueryAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQueryAt("mail@ex", 7)).toBeNull();
    expect(mentionQueryAt("Ask @ada now", 12)).toBeNull();
  });

  test("writes the chosen id where the @query was, and moves the caret after it", () => {
    const id = "usr_" + "a".repeat(32);
    expect(insertMention("Ask @ad please", 4, 7, id)).toEqual({ text: `Ask @[${id}]  please`, caret: 4 + id.length + 4 });
  });
});
