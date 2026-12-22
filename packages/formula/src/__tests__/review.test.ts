// Regressions for the independent review of KA-1 (recorded in the PR).
import { describe, expect, it } from "vitest";
import { compile, evaluate, T, type Schema, type Value } from "../index.js";
import { val } from "./helpers.js";

const S: Schema = {
  properties: [
    { id: "t", name: "T", type: T.text },
    { id: "l", name: "L", type: T.list(T.number) },
    { id: "ll", name: "LL", type: T.list(T.list(T.number)) },
    { id: "p", name: "P", type: T.list(T.person) },
    { id: "r", name: "R", type: T.list(T.page) },
    { id: "d", name: "D", type: T.date },
    { id: "n", name: "N", type: T.number },
  ],
};

function ev(src: string, row: Record<string, unknown>) {
  const c = compile(src, S);
  if (!c.ok) throw new Error(c.error.message);
  return evaluate(c.value, row as Record<string, Value>);
}

describe("malformed row values never throw", () => {
  it.each([
    ['lower(prop("T"))', { t: { t: "text" } }],
    ['length(prop("L"))', { l: { t: "list" } }],
    ['format(prop("T"))', { t: { t: "bogus" } }],
    ['prop("N") + 1', { n: { t: "number", v: "5" } }],
    ['prop("N") + 1', { n: null }],
    ['prop("N") + 1', { n: "5" }],
    ['format(prop("D"))', { d: { t: "date", start: "x", end: null, time: false } }],
    ['length(prop("L"))', { l: { t: "list", items: [1, 2] } }],
    ['first(prop("P")).name()', { p: { t: "list", items: [{ t: "person", id: 1 }] } }],
  ])("%s with %j", (src, row) => {
    expect(() => ev(src, row)).not.toThrow();
    expect(ev(src, row)).toEqual({ value: { t: "empty" }, error: "type_mismatch" });
  });

  it("a NaN number and an out-of-range date read as empty", () => {
    expect(ev('prop("N")', { n: { t: "number", v: Number.NaN } }).value).toEqual({ t: "empty" });
    expect(ev('prop("D")', { d: { t: "date", start: 1e20, end: null, time: false } }).value).toEqual({ t: "empty" });
  });
});

describe("row values hold the text and list limits", () => {
  it("refuses text over 2,000 characters and lists over 1,000 items", () => {
    expect(ev('prop("T")', { t: { t: "text", v: "a".repeat(2001) } }).error).toBe("text_too_long");
    const big = { t: "list", items: Array.from({ length: 1001 }, () => ({ t: "number", v: 1 })) };
    expect(ev('length(prop("L"))', { l: big }).error).toBe("list_too_long");
  });

  it("counts nested items toward the cap", () => {
    const inner = { t: "list", items: Array.from({ length: 40 }, () => ({ t: "number", v: 1 })) };
    const ll = { t: "list", items: Array.from({ length: 40 }, () => inner) };
    expect(ev('count(prop("LL"))', { ll }).error).toBe("list_too_long");
  });
});

describe("work on nested values is counted", () => {
  it("comparing big lists costs steps by their size", () => {
    const l = { t: "list", items: Array.from({ length: 1000 }, (_, i) => ({ t: "number", v: i })) };
    const src = Array(6).fill('prop("L") == prop("L")').join(" and ");
    expect(ev(src, { l }).error).toBe("step_limit");
  });
});

describe("the value matches the stored result type", () => {
  it("writes a person or page result as text", () => {
    const c = compile('first(prop("P"))', S);
    expect(c.ok && c.value.resultType).toBe("text");
    const row = { p: { t: "list", items: [{ t: "person", id: "u", name: "Ada", email: "a@x" }] } };
    expect(ev('first(prop("P"))', row).value).toEqual({ t: "text", v: "Ada" });
    expect(ev('if(true, first(prop("R")), empty)', { r: { t: "list", items: [{ t: "page", id: "p", title: "Keeper" }] } }).value).toEqual({ t: "text", v: "Keeper" });
  });
});

describe("smaller semantics", () => {
  it.each([
    ['dateAdd(today(), 1, "constructor")', null],
    ['dateBetween(today(), today(), "__proto__")', null],
    ['parseDate("2026-01-01T10:00+99:99")', null],
    ['toNumber("0x1F")', null],
    ['toNumber("Infinity")', null],
    ['toNumber("-1.5e3")', -1500],
    ['dateRange(parseDate("2026-01-05"), parseDate("2026-01-01"))', ["2026-01-01", "2026-01-05"]],
    ['dateAdd(parseDate("2026-01-01"), 0.5, "days")', "2026-01-01T12:00:00.000Z"],
    ["round(2.5) + round(-2.5)", 0],
  ])("%s", (src, want) => {
    expect(val(src)).toEqual(want);
  });

  it("a unit read from the prototype is invalid_argument", () => {
    expect(ev('dateAdd(prop("D"), 1, "constructor")', { d: { t: "date", start: 0, end: null, time: false } }).error).toBe("invalid_argument");
  });

  it("sums of many properties parse", () => {
    const many: Schema = { properties: Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, type: T.number })) };
    const c = compile(many.properties.map((p) => `prop("${p.name}")`).join(" + "), many);
    expect(c.ok).toBe(true);
  });

  it("quotes at most 24 characters of a bad token", () => {
    const c = compile(`1 ${"x".repeat(1500)}`, S);
    expect(!c.ok && c.error.message.length).toBeLessThan(120);
  });
});
