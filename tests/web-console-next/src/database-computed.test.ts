// KA-4: what relation, rollup and formula cells show, and the formula
// editor's preview (lib/database-computed.ts).

import type { PublicDatabase, PublicProperty, PublicRow } from "@saas/contracts/databases";
import { formatComputed, formulaSchema, previewFormula, relationChips, rollupFunctionsFor } from "@/lib/database-computed";

const prop = (p: Partial<PublicProperty> & Pick<PublicProperty, "id" | "name" | "type">): PublicProperty => ({
  databaseId: "pg_db",
  position: "a0",
  config: {},
  ...p,
});

const STATUS = prop({
  id: "prop_s",
  name: "Status",
  type: "status",
  config: { options: [{ id: "opt_done", name: "Done", color: "green", group: "Complete" }] },
});
const POINTS = prop({ id: "prop_p", name: "Points", type: "number" });
const DUE = prop({ id: "prop_d", name: "Due", type: "date" });
const REL = prop({ id: "prop_r", name: "Project", type: "relation" });
const DB: Pick<PublicDatabase, "properties"> = { properties: [STATUS, POINTS, DUE, REL] };
const ROW: PublicRow = {
  id: "pg_row",
  title: "Write spec",
  icon: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  createdBy: "usr_1",
  updatedAt: "2026-12-02T09:00:00.000Z",
  position: "a0",
  values: { prop_s: "opt_done", prop_p: 3, prop_d: { start: "2026-12-24" } },
};

describe("formatComputed", () => {
  test.each([
    [prop({ id: "f", name: "F", type: "formula", config: { resultType: "number" } }), 2.5, "2.5"],
    [prop({ id: "f", name: "F", type: "formula", config: { resultType: "number" } }), 0.1 + 0.2, "0.3"],
    [prop({ id: "f", name: "F", type: "formula", config: { resultType: "boolean" } }), true, "✓"],
    [prop({ id: "f", name: "F", type: "formula", config: { resultType: "boolean" } }), false, ""],
    [prop({ id: "f", name: "F", type: "formula", config: { resultType: "date" } }), { start: "2026-12-24" }, "Dec 24, 2026"],
    [prop({ id: "f", name: "F", type: "rollup", config: { resultType: "list", fn: "show_original" } }), ["a", "b"], "a, b"],
    [prop({ id: "f", name: "F", type: "rollup", config: { resultType: "number", fn: "percent_checked" } }), 0.5, "50%"],
    [prop({ id: "f", name: "F", type: "formula", config: { resultType: "text" } }), undefined, ""],
  ])("%#", (p, v, want) => {
    expect(formatComputed(p, v as never)).toBe(want);
  });
});

describe("relationChips", () => {
  const related = new Map([
    ["pg_a", { id: "pg_a", title: "A", icon: null }],
    ["pg_b", { id: "pg_b", title: "B", icon: null }],
    ["pg_c", { id: "pg_c", title: "C", icon: null }],
    ["pg_d", { id: "pg_d", title: "D", icon: null }],
  ]);
  test("three chips, then +N, and hidden rows counted, never named", () => {
    const row = { values: { prop_r: ["pg_a", "pg_b", "pg_c", "pg_d"] }, relations: { prop_r: { total: 6, hidden: 2 } } };
    const chips = relationChips(row, "prop_r", related);
    expect(chips.shown.map((c) => c.title)).toEqual(["A", "B", "C"]);
    expect(chips.hidden).toBe(2);
    expect(chips.more).toBe(1);
  });
  test("no links, no chips", () => {
    expect(relationChips({ values: {} }, "prop_r", related)).toEqual({ shown: [], hidden: 0, more: 0 });
  });
});

describe("rollupFunctionsFor", () => {
  test("numbers sum, dates take earliest, checkboxes count checked; anything counts", () => {
    expect(rollupFunctionsFor(POINTS)).toContain("sum");
    expect(rollupFunctionsFor(POINTS)).not.toContain("earliest");
    expect(rollupFunctionsFor(DUE)).toEqual(expect.arrayContaining(["earliest", "latest", "date_range"]));
    expect(rollupFunctionsFor(prop({ id: "c", name: "C", type: "checkbox" }))).toContain("percent_checked");
    expect(rollupFunctionsFor(null)).toEqual(expect.arrayContaining(["count", "show_original"]));
    expect(rollupFunctionsFor(null)).not.toContain("sum");
  });
});

describe("previewFormula", () => {
  test("evaluates on the first row as the server would", () => {
    expect(previewFormula('prop("Points") * 2', DB, ROW)).toMatchObject({ text: "6", resultType: "number", error: null });
    expect(previewFormula('prop("Status") == "Done"', DB, ROW).text).toBe("✓");
    expect(previewFormula('upper(prop("Name"))', DB, ROW).text).toBe("WRITE SPEC");
    expect(previewFormula('formatDate(prop("Due"), "MMM DD")', DB, ROW).text).toBe("Dec 24");
  });
  test("an error carries its column; a relation cannot be read", () => {
    expect(previewFormula('1 + prop("Nope")', DB, ROW).error).toEqual({ message: "There is no property “Nope”", at: 4 });
    expect(previewFormula('prop("Project")', DB, ROW).error?.at).toBe(0);
    expect(previewFormula("1 / 0", DB, ROW).error?.message).toBe("Division by zero");
  });
  test("now() is volatile, and a fixed clock evaluates it", () => {
    const p = previewFormula('dateBetween(prop("Due"), now(), "days")', DB, ROW, { now: Date.UTC(2026, 11, 22) });
    expect(p).toMatchObject({ volatile: true, text: "2" });
  });
  test("the schema leaves out relations and the formula itself, and offers the title as Name", () => {
    const names = formulaSchema({ properties: [...DB.properties, prop({ id: "prop_f", name: "Self", type: "formula" })] }, "prop_f").properties.map((p) => p.name);
    expect(names).toEqual(["Status", "Points", "Due", "Name"]);
  });
});
