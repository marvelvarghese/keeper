// KD-6: building a view's filter, sorts and columns (lib/database-filters.ts).

import type { PublicProperty, PublicView } from "@saas/contracts/databases";
import {
  addSort,
  canDeleteView,
  defaultCondition,
  describeCondition,
  describeGroup,
  describeSort,
  fieldById,
  fieldsOf,
  freshViewName,
  fromFilter,
  isComplete,
  moveItem,
  operatorsFor,
  sortableFields,
  toFilter,
  toggleVisible,
  viewNeighbours,
  visibleIds,
  withOperator,
} from "@/lib/database-filters";

function prop(id: string, name: string, type: PublicProperty["type"], config: PublicProperty["config"] = {}): PublicProperty {
  return { id, databaseId: "pg_db", name, type, config, position: "a" };
}

const status = prop("prop_s", "Status", "status", {
  options: [
    { id: "opt_todo", name: "Not started", color: "gray", group: "To-do" },
    { id: "opt_done", name: "Done", color: "green", group: "Complete" },
  ],
});
const due = prop("prop_d", "Due", "date");
const points = prop("prop_n", "Points", "number");
const done = prop("prop_c", "Done?", "checkbox");
const tags = prop("prop_t", "Tags", "multi_select", { options: [{ id: "opt_x", name: "Bug", color: "red" }] });
const owner = prop("prop_p", "Owner", "person");
const files = prop("prop_f", "Files", "files");
const properties = [status, due, points, done, tags, owner, files];

function view(id: string, position: string, name = id): PublicView {
  return { id, databaseId: "pg_db", name, type: "table", config: {}, position };
}

describe("operators", () => {
  it("offers what the query accepts for each type", () => {
    expect(operatorsFor("status").map((o) => o.op)).toEqual(["is", "is_not", "is_any_of", "group_is", "is_empty", "is_not_empty"]);
    expect(operatorsFor("number").map((o) => o.op)).toContain(">=");
    expect(operatorsFor("checkbox").map((o) => o.op)).toEqual(["is"]);
    expect(operatorsFor("files").map((o) => o.op)).toEqual(["is_empty", "is_not_empty"]);
    expect(operatorsFor("text", "title").map((o) => o.op)).toContain("starts_with");
    expect(operatorsFor("created_by", "created_by").map((o) => o.op)).toEqual(["is", "is_not"]);
  });
});

describe("conditions", () => {
  it("starts a condition on a field's first operator; a checkbox starts checked", () => {
    expect(defaultCondition(fieldById(properties, "prop_s")!)).toEqual({ property: "prop_s", op: "is" });
    expect(defaultCondition(fieldById(properties, "prop_c")!)).toEqual({ property: "prop_c", op: "is", value: true });
    expect(defaultCondition(fieldById(properties, "title")!)).toEqual({ property: "title", op: "contains" });
  });

  it("keeps a value that still fits when the operator changes", () => {
    const f = fieldById(properties, "prop_s")!;
    expect(withOperator(f, { property: "prop_s", op: "is", value: "opt_done" }, "is_not")).toEqual({ property: "prop_s", op: "is_not", value: "opt_done" });
    expect(withOperator(f, { property: "prop_s", op: "is", value: "opt_done" }, "is_any_of")).toEqual({ property: "prop_s", op: "is_any_of", value: ["opt_done"] });
    expect(withOperator(f, { property: "prop_s", op: "is", value: "opt_done" }, "is_empty")).toEqual({ property: "prop_s", op: "is_empty" });
  });

  it("knows when a condition can run", () => {
    expect(isComplete(properties, { property: "prop_s", op: "is" })).toBe(false);
    expect(isComplete(properties, { property: "prop_s", op: "is", value: "opt_done" })).toBe(true);
    expect(isComplete(properties, { property: "prop_s", op: "group_is", value: "Complete" })).toBe(true);
    expect(isComplete(properties, { property: "prop_s", op: "group_is", value: "Later" })).toBe(false);
    expect(isComplete(properties, { property: "prop_n", op: ">", value: 3 })).toBe(true);
    expect(isComplete(properties, { property: "prop_n", op: ">", value: Number.NaN })).toBe(false);
    expect(isComplete(properties, { property: "prop_d", op: "before", value: "2026-12-22" })).toBe(true);
    expect(isComplete(properties, { property: "prop_t", op: "contains_any", value: [] })).toBe(false);
    expect(isComplete(properties, { property: "prop_f", op: "is_empty" })).toBe(true);
    expect(isComplete(properties, { property: "prop_gone", op: "is_empty" })).toBe(false);
  });
});

describe("the filter", () => {
  it("reads a saved filter into one list joined by and or or", () => {
    expect(fromFilter(undefined)).toEqual({ mode: "and", items: [] });
    expect(fromFilter({ or: [{ property: "prop_s", op: "is_empty" }] })).toEqual({ mode: "or", items: [{ property: "prop_s", op: "is_empty" }] });
  });

  it("saves only what can run, and nothing when nothing can", () => {
    const model = {
      mode: "and" as const,
      items: [
        { property: "prop_s", op: "is", value: "opt_done" },
        { property: "prop_n", op: ">" },
      ],
    };
    expect(toFilter(properties, model)).toEqual({ and: [{ property: "prop_s", op: "is", value: "opt_done" }] });
    expect(toFilter(properties, { mode: "or", items: [{ property: "prop_n", op: ">" }] })).toBeUndefined();
  });

  it("keeps an inner group it does not open", () => {
    const inner = { or: [{ property: "prop_c", op: "is", value: true }] };
    expect(toFilter(properties, { mode: "and", items: [inner] })).toEqual({ and: [inner] });
    expect(describeGroup(inner)).toBe("1 condition (any)");
  });

  it("words each pill", () => {
    const people = new Map([["usr_ada", "Ada"]]);
    expect(describeCondition(properties, { property: "prop_s", op: "is", value: "opt_done" })).toBe("Status is Done");
    expect(describeCondition(properties, { property: "prop_d", op: "before", value: "2026-12-22" })).toBe("Due is before Dec 22, 2026");
    expect(describeCondition(properties, { property: "prop_t", op: "is_empty" })).toBe("Tags is empty");
    expect(describeCondition(properties, { property: "prop_c", op: "is", value: false })).toBe("Done? is unchecked");
    expect(describeCondition(properties, { property: "prop_p", op: "contains", value: "usr_ada" }, people)).toBe("Owner is Ada");
    expect(describeCondition(properties, { property: "title", op: "contains", value: "plan" })).toBe("Name contains “plan”");
    expect(describeCondition(properties, { property: "prop_gone", op: "is" })).toBe("A removed property");
  });
});

describe("sorts", () => {
  it("adds up to three, each field once", () => {
    let sorts = addSort([], "prop_d");
    sorts = addSort(sorts, "prop_d");
    sorts = addSort(sorts, "prop_n");
    sorts = addSort(sorts, "title");
    sorts = addSort(sorts, "prop_s");
    expect(sorts.map((s) => s.property)).toEqual(["prop_d", "prop_n", "title"]);
  });
  it("offers fields not yet sorted on, without lists", () => {
    const ids = sortableFields(properties, [{ property: "prop_d", direction: "asc" }]).map((f) => f.id);
    expect(ids).toEqual(["title", "prop_s", "prop_n", "prop_c", "created_time", "last_edited_time"]);
  });
  it("words a sort", () => {
    expect(describeSort(properties, { property: "prop_d", direction: "asc" })).toBe("Due ascending");
    expect(describeSort(properties, { property: "title", direction: "desc" })).toBe("Name descending");
  });
  it("moves an item", () => {
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b"], 0, 5)).toEqual(["a", "b"]);
  });
});

describe("columns", () => {
  it("lists every property when the view lists none", () => {
    expect(visibleIds(properties.slice(0, 2), undefined)).toEqual(["title", "prop_s", "prop_d"]);
    expect(visibleIds(properties, ["title", "prop_d", "prop_gone"])).toEqual(["title", "prop_d"]);
  });
  it("hides and shows one property", () => {
    expect(toggleVisible(properties.slice(0, 2), undefined, "prop_s")).toEqual(["title", "prop_d"]);
    expect(toggleVisible(properties, ["title", "prop_d"], "prop_n")).toEqual(["title", "prop_d", "prop_n"]);
  });
  it("names fields with the title first", () => {
    expect(fieldsOf([status]).map((f) => f.name)).toEqual(["Name", "Status"]);
  });
});

describe("views", () => {
  it("names a new view of a type", () => {
    expect(freshViewName([view("v1", "a0", "Table")], "table")).toBe("Table 2");
    expect(freshViewName([view("v1", "a0", "Table")], "board")).toBe("Board");
  });
  it("never deletes the last view", () => {
    expect(canDeleteView([view("v1", "a0")])).toBe(false);
    expect(canDeleteView([view("v1", "a0"), view("v2", "a1")])).toBe(true);
  });
  it("puts a moved view between its new neighbours", () => {
    const views = [view("v1", "a0"), view("v2", "a1"), view("v3", "a2")];
    expect(viewNeighbours(views, 2, 0)).toEqual({ before: null, after: "a0" });
    expect(viewNeighbours(views, 0, 1)).toEqual({ before: "a1", after: "a2" });
    expect(viewNeighbours(views, 0, 2)).toEqual({ before: "a2", after: null });
    expect(viewNeighbours(views, 1, 1)).toBeNull();
    expect(viewNeighbours(views, 0, 3)).toBeNull();
  });
});
