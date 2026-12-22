// KD-7: a board's columns, drops and cards (lib/database-board.ts).

import type { PublicProperty, PublicRow, PublicView } from "@saas/contracts/databases";
import {
  NO_VALUE,
  boardColumns,
  cardProperties,
  columnValue,
  dropAnchor,
  groupProperty,
  groupableProperties,
  reorderRows,
} from "@/lib/database-board";

function prop(id: string, type: PublicProperty["type"], config: PublicProperty["config"] = {}): PublicProperty {
  return { id, databaseId: "pg_db", name: id, type, config, position: "a" };
}
function row(id: string, values: PublicRow["values"] = {}): PublicRow {
  return { id, title: id, icon: null, createdAt: "", createdBy: "usr_a", updatedAt: "", position: id, values };
}
function view(config: PublicView["config"] = {}): PublicView {
  return { id: "view_1", databaseId: "pg_db", name: "Board", type: "board", config, position: "a0" };
}

const status = prop("prop_s", "status", {
  options: [
    { id: "opt_todo", name: "Not started", color: "gray", group: "To-do" },
    { id: "opt_doing", name: "In progress", color: "blue", group: "In progress" },
    { id: "opt_done", name: "Done", color: "green", group: "Complete" },
  ],
});
const kind = prop("prop_k", "select", { options: [{ id: "opt_bug", name: "Bug", color: "red" }] });
const due = prop("prop_d", "date");
const note = prop("prop_n", "text");

describe("the group property", () => {
  it("is the view's, else the first status, else the first select", () => {
    expect(groupableProperties([due, kind, status]).map((p) => p.id)).toEqual(["prop_k", "prop_s"]);
    expect(groupProperty([kind, status], view())?.id).toBe("prop_s");
    expect(groupProperty([kind, status], view({ groupBy: "prop_k" }))?.id).toBe("prop_k");
    expect(groupProperty([kind], view({ groupBy: "prop_gone" }))?.id).toBe("prop_k");
    expect(groupProperty([due], view())).toBeUndefined();
  });
});

describe("columns", () => {
  const rows = [
    row("r1", { prop_s: "opt_done" }),
    row("r2", {}),
    row("r3", { prop_s: "opt_todo" }),
    row("r4", { prop_s: "opt_removed" }),
    row("r5", { prop_s: "opt_done" }),
  ];
  it("holds a column per option in order, then No value, rows in the order given", () => {
    const cols = boardColumns(status, rows);
    expect(cols.map((c) => c.id)).toEqual(["opt_todo", "opt_doing", "opt_done", NO_VALUE]);
    expect(cols.map((c) => c.rows.map((r) => r.id))).toEqual([["r3"], [], ["r1", "r5"], ["r2", "r4"]]);
  });
  it("can hide empty columns", () => {
    expect(boardColumns(status, rows, true).map((c) => c.id)).toEqual(["opt_todo", "opt_done", NO_VALUE]);
  });
  it("gives a column's value; No value clears", () => {
    expect(columnValue("opt_done")).toBe("opt_done");
    expect(columnValue(NO_VALUE)).toBeNull();
  });
});

describe("drops", () => {
  const column = [row("a"), row("b"), row("c")];
  it("goes first before the first other row", () => {
    expect(dropAnchor(column, "c", 0)).toEqual({ beforeId: "a" });
  });
  it("goes after the row above it, not counting itself", () => {
    expect(dropAnchor(column, "a", 1)).toEqual({ afterId: "b" });
    expect(dropAnchor(column, "a", 9)).toEqual({ afterId: "c" });
    expect(dropAnchor(column, "x", 3)).toEqual({ afterId: "c" });
  });
  it("has no anchor in a column with no other row", () => {
    expect(dropAnchor([row("a")], "a", 0)).toBeNull();
    expect(dropAnchor([], "a", 0)).toBeNull();
  });
  it("reorders rows for the optimistic view", () => {
    expect(reorderRows(column, "a", { afterId: "c" }).map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(reorderRows(column, "c", { beforeId: "a" }).map((r) => r.id)).toEqual(["c", "a", "b"]);
    expect(reorderRows(column, "c", { beforeId: "zz" }).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});

describe("cards", () => {
  it("show up to three filled properties, never the group one, in the view's order", () => {
    const r = row("r", { prop_s: "opt_done", prop_d: { start: "2026-12-22" }, prop_n: "hi", prop_k: "opt_bug" });
    const props = [status, kind, due, note];
    expect(cardProperties(props, undefined, "prop_s", r).map((p) => p.id)).toEqual(["prop_k", "prop_d", "prop_n"]);
    expect(cardProperties(props, ["title", "prop_n", "prop_s"], "prop_s", r).map((p) => p.id)).toEqual(["prop_n"]);
    expect(cardProperties(props, undefined, "prop_s", row("e", { prop_n: "", prop_k: "opt_bug" })).map((p) => p.id)).toEqual(["prop_k"]);
  });
});
