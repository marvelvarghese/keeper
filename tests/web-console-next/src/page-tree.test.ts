import type { PublicPage } from "@saas/contracts/pages";
import {
  comparePosition,
  dropZoneAt,
  flattenVisible,
  insertSibling,
  pageTitle,
  parseExpanded,
  patchInList,
  removeFromList,
  resolveDrop,
  serializeExpanded,
  settleInList,
  sortSiblings,
  treeStateKey,
  MAX_REMEMBERED_EXPANDED,
} from "@web-console-next/lib/page-tree";
import { pageIdFromPath, pagePath } from "@web-console-next/lib/routes";
import { formatAgo } from "@web-console-next/lib/relative-time";
import { PAGE_EMOJI, randomEmoji } from "@web-console-next/lib/emoji";

function page(id: string, position: string, parentId: string | null = null, extra: Partial<PublicPage> = {}): PublicPage {
  return {
    id,
    orgId: "org_1",
    parentId,
    kind: "page",
    databaseId: null,
    title: id,
    icon: null,
    cover: null,
    position,
    createdBy: "usr_1",
    updatedBy: "usr_1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    trashedAt: null,
    trashedRoot: null,
    hasChildren: false,
    ...extra,
  };
}

const ids = (list: readonly { id: string }[]) => list.map((p) => p.id);

describe("sibling order", () => {
  it("compares positions as bytes, as the server does", () => {
    // Base-62 fractional indexes: uppercase sorts before lowercase.
    expect(comparePosition("Zz", "a0")).toBeLessThan(0);
    expect(comparePosition("a0", "a0V")).toBeLessThan(0);
    expect(ids(sortSiblings([page("c", "a2"), page("a", "Zz"), page("b", "a0V")]))).toEqual(["a", "b", "c"]);
  });

  it("inserts after, before, or at the end", () => {
    const list = [page("a", "a0"), page("b", "a1"), page("c", "a2")];
    expect(ids(insertSibling(list, page("x", "?"), { afterId: "a" }))).toEqual(["a", "x", "b", "c"]);
    expect(ids(insertSibling(list, page("x", "?"), { beforeId: "a" }))).toEqual(["x", "a", "b", "c"]);
    expect(ids(insertSibling(list, page("x", "?")))).toEqual(["a", "b", "c", "x"]);
    expect(ids(insertSibling(list, page("x", "?"), { afterId: "missing" }))).toEqual(["a", "b", "c", "x"]);
  });

  it("moves a page within its own list without duplicating it", () => {
    const list = [page("a", "a0"), page("b", "a1"), page("c", "a2")];
    expect(ids(insertSibling(list, list[0]!, { afterId: "c" }))).toEqual(["b", "c", "a"]);
    expect(ids(insertSibling(list, list[2]!, { beforeId: "a" }))).toEqual(["c", "a", "b"]);
  });

  it("removes, patches and settles", () => {
    const list = [page("a", "a0"), page("b", "a1")];
    expect(ids(removeFromList(list, "a"))).toEqual(["b"]);
    expect(patchInList(list, "b", { title: "Renamed" })[1]!.title).toBe("Renamed");
    expect(patchInList(list, "zzz", { title: "x" })).toBe(list);
    // The server's answer places a page by its position.
    const optimistic = [page("x", "?"), page("a", "a0"), page("b", "a1")];
    expect(ids(settleInList(optimistic, page("x", "a2")))).toEqual(["a", "b", "x"]);
    expect(settleInList(list, page("q", "a5"))).toBe(list);
  });
});

describe("drop zones", () => {
  it("splits a 30px row into a quarter above, the middle, a quarter below", () => {
    expect(dropZoneAt(2, 30)).toBe("before");
    expect(dropZoneAt(15, 30)).toBe("inside");
    expect(dropZoneAt(28, 30)).toBe("after");
  });
  it("gives an expanded row's bottom to its children", () => {
    expect(dropZoneAt(28, 30, true)).toBe("inside");
  });
});

describe("resolveDrop", () => {
  const siblings = [page("a", "a0"), page("b", "a1"), page("c", "a2")];

  it("turns before/after into beforeId/afterId under the target's parent", () => {
    expect(resolveDrop({ draggedId: "x", dragged: page("x", "z", "p"), target: siblings[1]!, zone: "before", siblings }))
      .toEqual({ id: "x", parentId: null, beforeId: "b" });
    expect(resolveDrop({ draggedId: "x", dragged: page("x", "z", "p"), target: siblings[1]!, zone: "after", siblings }))
      .toEqual({ id: "x", parentId: null, afterId: "b" });
  });

  it("nests on inside", () => {
    expect(resolveDrop({ draggedId: "a", dragged: siblings[0]!, target: siblings[2]!, zone: "inside", siblings }))
      .toEqual({ id: "a", parentId: "c" });
  });

  it("ignores a drop onto itself or right beside where it already is", () => {
    expect(resolveDrop({ draggedId: "b", dragged: siblings[1]!, target: siblings[1]!, zone: "inside", siblings })).toBeNull();
    expect(resolveDrop({ draggedId: "a", dragged: siblings[0]!, target: siblings[1]!, zone: "before", siblings })).toBeNull();
    expect(resolveDrop({ draggedId: "c", dragged: siblings[2]!, target: siblings[1]!, zone: "after", siblings })).toBeNull();
    // …but one row further is a real move.
    expect(resolveDrop({ draggedId: "a", dragged: siblings[0]!, target: siblings[2]!, zone: "before", siblings }))
      .toEqual({ id: "a", parentId: null, beforeId: "c" });
  });

  it("moves to another section when dropped beside one of its top pages (KT-3)", () => {
    const own = page("w", "a0", null, { teamspaceId: null });
    const theirs = [page("t1", "a0", null, { teamspaceId: "prj_1" }), page("t2", "a1", null, { teamspaceId: "prj_1" })];
    expect(resolveDrop({ draggedId: "w", dragged: own, target: theirs[1]!, zone: "before", siblings: theirs })).toEqual({ id: "w", parentId: null, teamspaceId: "prj_1", beforeId: "t2" });
    // Back out again: null is a place, not "unsaid".
    expect(resolveDrop({ draggedId: "t1", dragged: theirs[0]!, target: own, zone: "after", siblings: [own] })).toEqual({ id: "t1", parentId: null, teamspaceId: null, afterId: "w" });
    // Within a section, and under a parent, the section is not named.
    expect(resolveDrop({ draggedId: "t1", dragged: theirs[0]!, target: theirs[1]!, zone: "after", siblings: theirs })).toEqual({ id: "t1", parentId: null, afterId: "t2" });
    expect(resolveDrop({ draggedId: "w", dragged: own, target: theirs[0]!, zone: "inside", siblings: theirs })).toEqual({ id: "w", parentId: "t1" });
  });

  it("refuses a drop into the page's own subtree", () => {
    const child = page("k", "a0", "a");
    const isDescendant = (ancestor: string, id: string) => ancestor === "a" && id === "k";
    expect(resolveDrop({ draggedId: "a", dragged: siblings[0]!, target: child, zone: "inside", siblings: [child], isDescendant })).toBeNull();
  });
});

describe("flattenVisible", () => {
  it("walks expanded pages whose children are loaded", () => {
    const root = [page("a", "a0", null, { hasChildren: true }), page("b", "a1", null, { hasChildren: true })];
    const children: Record<string, PublicPage[]> = { a: [page("a1", "a0", "a")], b: [page("b1", "a0", "b")] };
    const rows = flattenVisible(root, (id) => children[id], new Set(["a"]));
    expect(rows.map((r) => `${r.page.id}@${r.depth}`)).toEqual(["a@0", "a1@1", "b@0"]);
    expect(flattenVisible(root, () => undefined, new Set(["a"])).map((r) => r.page.id)).toEqual(["a", "b"]);
  });
});

describe("remembered expansion", () => {
  it("is kept per workspace", () => {
    expect(treeStateKey("keeper.next", "org_1")).toBe("keeper.next.tree.org_1");
  });
  it("round-trips and tolerates junk", () => {
    expect([...parseExpanded(serializeExpanded(new Set(["a", "b"])))]).toEqual(["a", "b"]);
    expect(parseExpanded(null).size).toBe(0);
    expect(parseExpanded("{not json").size).toBe(0);
    expect(parseExpanded('{"a":1}').size).toBe(0);
    expect([...parseExpanded('["a", 3, "", null]')]).toEqual(["a"]);
  });
  it("keeps the newest when there are too many", () => {
    const many = new Set(Array.from({ length: MAX_REMEMBERED_EXPANDED + 5 }, (_, i) => `p${i}`));
    const kept = parseExpanded(serializeExpanded(many));
    expect(kept.size).toBe(MAX_REMEMBERED_EXPANDED);
    expect(kept.has("p0")).toBe(false);
    expect(kept.has(`p${MAX_REMEMBERED_EXPANDED + 4}`)).toBe(true);
  });
});

describe("page names and addresses", () => {
  it("calls a page with no title Untitled", () => {
    expect(pageTitle({ title: "" })).toBe("Untitled");
    expect(pageTitle({ title: "  " })).toBe("Untitled");
    expect(pageTitle({ title: "Plan" })).toBe("Plan");
    expect(pageTitle(null)).toBe("Untitled");
  });
  it("builds and reads a page's address", () => {
    expect(pagePath("acme", "pg_1")).toBe("/w/acme/p/pg_1");
    expect(pageIdFromPath("/w/acme/p/pg_1")).toBe("pg_1");
    expect(pageIdFromPath("/w/acme/home")).toBeNull();
  });
});

describe("formatAgo", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  it("is short", () => {
    expect(formatAgo("2026-12-10T11:59:30Z", now)).toBe("Just now");
    expect(formatAgo("2026-12-10T11:55:00Z", now)).toBe("5m ago");
    expect(formatAgo("2026-12-10T10:00:00Z", now)).toBe("2h ago");
    expect(formatAgo("2026-12-07T12:00:00Z", now)).toBe("3d ago");
  });
  it("names the day after a week, and the year when it is not this one", () => {
    expect(formatAgo("2026-03-04T12:00:00", now)).toBe("Mar 4");
    expect(formatAgo("2025-03-04T12:00:00", now)).toBe("Mar 4, 2025");
  });
  it("does not go negative or break on junk", () => {
    expect(formatAgo("2026-12-10T12:05:00Z", now)).toBe("Just now");
    expect(formatAgo("nope", now)).toBe("");
  });
});

describe("the icon picker's emoji", () => {
  it("are unique, and one can be picked at random", () => {
    expect(new Set(PAGE_EMOJI).size).toBe(PAGE_EMOJI.length);
    expect(randomEmoji(() => 0)).toBe(PAGE_EMOJI[0]);
    expect(randomEmoji(() => 0.9999)).toBe(PAGE_EMOJI[PAGE_EMOJI.length - 1]);
  });
});
