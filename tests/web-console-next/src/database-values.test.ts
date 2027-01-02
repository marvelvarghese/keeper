// KD-5: what a database cell shows and writes, and the table's window
// (lib/database-values.ts).

import type { PublicProperty } from "@saas/contracts/databases";
import {
  currencyChoices,
  currencyOf,
  editText,
  formatDate,
  formatValue,
  freshPropertyName,
  nearEnd,
  newOption,
  nextOptionColor,
  parseInput,
  toggleOption,
  visibleProperties,
  visibleRange,
  withVisible,
} from "@/lib/database-values";

function prop(type: PublicProperty["type"], config: PublicProperty["config"] = {}, id = "prop_1"): PublicProperty {
  return { id, databaseId: "pg_db", name: type, type, config, position: "a" };
}

const status = prop("status", {
  options: [
    { id: "opt_a", name: "Not started", color: "gray", group: "To-do" },
    { id: "opt_b", name: "Done", color: "green", group: "Complete" },
  ],
});

describe("formatValue", () => {
  it("shows each type as its cell does", () => {
    expect(formatValue(prop("text"), "hello")).toBe("hello");
    expect(formatValue(prop("number"), 3.5)).toBe("3.5");
    expect(formatValue(prop("number", { numberFormat: "percent" }), 0.25)).toBe("25%");
    expect(formatValue(prop("number", { numberFormat: "currency" }), 12)).toBe("$12.00");
    expect(formatValue(prop("checkbox"), true)).toBe("Yes");
    expect(formatValue(prop("checkbox"), false)).toBe("");
    expect(formatValue(status, "opt_b")).toBe("Done");
    expect(formatValue(prop("multi_select", status.config), ["opt_a", "opt_b"])).toBe("Not started, Done");
    expect(formatValue(prop("date"), { start: "2026-12-22" })).toBe("Dec 22, 2026");
    expect(formatValue(prop("date"), { start: "2026-12-22", end: "2026-12-24" })).toBe("Dec 22, 2026 → Dec 24, 2026");
    expect(formatValue(prop("files"), ["file_1", "file_2"])).toBe("2 files");
    expect(formatValue(prop("created_time"), "2026-12-22T09:30:00.000Z")).toBe("Dec 22, 2026 09:30");
  });

  it("shows money in the property's currency, and a plain number with its unit (KQ-1)", () => {
    expect(formatValue(prop("number", { numberFormat: "currency", currency: "INR" }), 1234567)).toBe("₹12,34,567.00");
    expect(formatValue(prop("number", { numberFormat: "currency", currency: "JPY" }), 1200)).toBe("¥1,200");
    expect(formatValue(prop("number", { unit: "km" }), 4.6)).toBe("4.6 km");
    expect(formatValue(prop("number", { numberFormat: "percent", unit: "km" }), 0.5)).toBe("50%");
    expect(currencyOf("en-IN")).toBe("INR");
    expect(currencyOf("ml-Mlym-IN")).toBe("INR");
    expect(currencyOf("en")).toBe("USD");
    expect(currencyOf(undefined)).toBe("USD");
    expect(currencyChoices("CHF")[0]).toEqual(["CHF", "CHF"]);
    expect(currencyChoices("INR")).toHaveLength(currencyChoices(undefined).length);
  });

  it("names people, and someone it does not know", () => {
    const people = new Map([["usr_ada", "Ada"]]);
    expect(formatValue(prop("person"), ["usr_ada", "usr_x"], people)).toBe("Ada, Someone");
    expect(formatValue(prop("created_by"), "usr_ada", people)).toBe("Ada");
  });

  it("shows nothing for an empty value or a removed option", () => {
    expect(formatValue(prop("text"), undefined)).toBe("");
    expect(formatValue(prop("text"), null)).toBe("");
    expect(formatValue(status, "opt_gone")).toBe("");
  });

  it("formats dates and keeps an unknown string as it is", () => {
    expect(formatDate("2026-01-05T14:07")).toBe("Jan 5, 2026 14:07");
    expect(formatDate("soon")).toBe("soon");
  });
});

describe("parseInput", () => {
  it("clears on empty text", () => {
    expect(parseInput(prop("number"), "  ")).toEqual({ ok: true, value: null });
  });
  it("reads numbers, with separators and a percent", () => {
    expect(parseInput(prop("number"), "1,234.5")).toEqual({ ok: true, value: 1234.5 });
    expect(parseInput(prop("number", { numberFormat: "percent" }), "25%")).toEqual({ ok: true, value: 0.25 });
    expect(parseInput(prop("number"), "abc").ok).toBe(false);
    expect(parseInput(prop("number"), "$").ok).toBe(false);
    expect(parseInput(prop("number", { numberFormat: "currency", currency: "INR" }), "₹1,23,456.50")).toEqual({ ok: true, value: 123456.5 });
    expect(parseInput(prop("number", { numberFormat: "currency", currency: "INR" }), "INR 500")).toEqual({ ok: true, value: 500 });
    expect(parseInput(prop("number", { unit: "km" }), "4.6 km")).toEqual({ ok: true, value: 4.6 });
  });
  it("checks emails, web addresses and phones", () => {
    expect(parseInput(prop("email"), "a@b.co")).toEqual({ ok: true, value: "a@b.co" });
    expect(parseInput(prop("email"), "nope").ok).toBe(false);
    expect(parseInput(prop("url"), "example.com")).toEqual({ ok: true, value: "https://example.com" });
    expect(parseInput(prop("url"), "javascript:alert(1)").ok).toBe(false);
    expect(parseInput(prop("phone"), "+1 (555) 010-2000").ok).toBe(true);
    expect(parseInput(prop("phone"), "call me").ok).toBe(false);
  });
  it("keeps text trimmed", () => {
    expect(parseInput(prop("text"), "  hi ")).toEqual({ ok: true, value: "hi" });
  });
  it("starts the field from the value", () => {
    expect(editText(prop("number"), 7)).toBe("7");
    expect(editText(prop("text"), "x")).toBe("x");
    expect(editText(prop("text"), undefined)).toBe("");
  });
});

describe("options", () => {
  it("makes a new option with a colour not yet used, in To-do for a status", () => {
    expect(newOption(status, " Blocked ")).toEqual({ name: "Blocked", color: "brown", group: "To-do" });
    expect(nextOptionColor(status.config.options!)).toBe("brown");
  });
  it("refuses an empty or taken name", () => {
    expect(newOption(status, "  ")).toBeNull();
    expect(newOption(status, "done")).toBeNull();
  });
  it("toggles a multi-select option", () => {
    expect(toggleOption(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleOption(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleOption(undefined, "a")).toEqual(["a"]);
  });
});

describe("property names and columns", () => {
  it("gives a new property a name no other has", () => {
    expect(freshPropertyName("text", ["Status"])).toBe("Text");
    expect(freshPropertyName("text", ["text", "Text 2"])).toBe("Text 3");
  });
  it("shows the view's columns in its order, skipping the title and unknown ids", () => {
    const a = prop("text", {}, "prop_a");
    const b = prop("number", {}, "prop_b");
    expect(visibleProperties([a, b])).toEqual([a, b]);
    expect(visibleProperties([a, b], ["title", "prop_b", "prop_gone", "prop_a"])).toEqual([b, a]);
  });
  it("adds a new property to a view that lists its columns", () => {
    expect(withVisible(undefined, "prop_c")).toBeUndefined();
    expect(withVisible(["title"], "prop_c")).toEqual(["title", "prop_c"]);
    expect(withVisible(["title", "prop_c"], "prop_c")).toEqual(["title", "prop_c"]);
  });
});

describe("the table's window", () => {
  it("mounts the rows in view and a few either side", () => {
    expect(visibleRange(0, 330, 5000)).toEqual({ start: 0, end: 18 });
    expect(visibleRange(33 * 1000, 330, 5000)).toEqual({ start: 992, end: 1018 });
    expect(visibleRange(33 * 4990, 330, 5000)).toEqual({ start: 4982, end: 5000 });
    expect(visibleRange(0, 330, 0)).toEqual({ start: 0, end: 0 });
  });
  it("asks for more near the end", () => {
    expect(nearEnd(70, 100)).toBe(true);
    expect(nearEnd(40, 100)).toBe(false);
  });
});
