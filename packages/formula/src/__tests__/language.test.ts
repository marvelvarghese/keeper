import { describe, expect, it } from "vitest";
import { check, compile, parse, tokenize, T } from "../index.js";
import { SCHEMA, compileError, val } from "./helpers.js";

describe("grammar", () => {
  it.each([
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["2 ^ 3 ^ 2", 512],
    ["-2 ^ 2", -4],
    ["2 ^ -1", 0.5],
    ["10 - 4 - 3", 3],
    ["7 % 4", 3],
    ["1.5e2", 150],
    ["--3", 3],
    ["not true or true", true],
    ["not (true or true)", false],
    ["! false && true", true],
    ["true and false or true", true],
    ["1 == 1", true],
    ["1 != 1", false],
    ['"a" < "b"', true],
    ["3 >= 3", true],
    ['"Total: " + 3', "Total: 3"],
    ['"Line\\n\\"quoted\\"\\t\\\\"', 'Line\n"quoted"\t\\'],
    ["[1, 2, 3]", [1, 2, 3]],
    ["[]", []],
    ['prop("Budget") * 2', 2400],
    ['prop("Name").upper().substring(0, 6)', "LAUNCH"],
    ['prop("Blank") + 1', null],
    ['prop("Blank") == empty', true],
    ['prop("Blank") < 3', false],
    ['prop("Due") > today()', true],
    ['prop("Due") == parseDate("2026-12-24")', true],
  ])("%s", (src, want) => {
    expect(val(src)).toEqual(want);
  });

  it.each([
    ["", "syntax"],
    ["1 +", "syntax"],
    ["(1", "syntax"],
    ["1 2", "syntax"],
    ["1 = 1", "syntax"],
    ["a & b", "syntax"],
    ["1 < 2 < 3", "syntax"],
    ['"open', "syntax"],
    ['"bad \\q escape"', "syntax"],
    ["Budget", "syntax"],
    ["prop(Budget)", "syntax"],
    ["1e999", "syntax"],
    ["#", "syntax"],
    ["and", "syntax"],
    ["unknownFn(1)", "unknown_function"],
    ["eval(1)", "unknown_function"],
    ["Function(1)", "unknown_function"],
    ["constructor(1)", "unknown_function"],
    ["__proto__(1)", "syntax"],
    ['"a".toString()', "unknown_function"],
  ])("refuses %j with %s", (src, code) => {
    const p = parse(src);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error.code).toBe(code);
  });

  it("points at the column of the error", () => {
    const p = parse("1 + (2 * )");
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error.at).toBe(9);
    const q = parse('if(true, 1, nope(2))');
    if (!q.ok) expect(q.error.at).toBe(12);
  });
});

describe("what the language leaves out (design §1.5)", () => {
  it.each([
    "map(prop(\"Tags\"), current)",
    "filter(prop(\"Scores\"), current > 1)",
    "find([1], current == 1)",
    "findIndex([1], current == 1)",
    "some([1], current == 1)",
    "every([1], current == 1)",
    "prop(\"Tags\").map(current)",
    "let(x, 1, x + 1)",
    "lets(x, 1, y, 2, x + y)",
    "test(\"abc\", \"a.*\")",
    "match(\"abc\", \"b\")",
    "\"abc\".test(\"a\")",
    "style(\"a\", \"b\")",
    "unstyle(\"a\")",
    "link(\"a\", \"b\")",
    "id()",
    "current",
    "index",
    "prop(\"Project\").prop(\"Owner\")",
  ])("refuses %s", (src) => {
    const p = parse(src);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error.code).toBe("unsupported");
  });
});

describe("check", () => {
  it("returns the result type, volatility and dependencies", () => {
    const c = compile('if(prop("Done"), 0, prop("Budget") + max(prop("Scores")))', SCHEMA);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.value.resultType).toBe("number");
    expect(c.value.volatile).toBe(false);
    expect(c.value.dependsOn).toEqual(["p_done", "p_num", "p_scores"]);
  });

  it("marks now() and today() volatile, and anything reading a volatile property", () => {
    const due = compile('dateBetween(prop("Due"), now(), "days") < 3', SCHEMA);
    expect(due.ok && due.value.volatile).toBe(true);
    expect(due.ok && due.value.resultType).toBe("boolean");
    const today = compile("today()", SCHEMA);
    expect(today.ok && today.value.volatile).toBe(true);
    const viaProp = compile('prop("Age") > 3', SCHEMA);
    expect(viaProp.ok && viaProp.value.volatile).toBe(true);
    expect(viaProp.ok && viaProp.value.dependsOn).toEqual(["p_vol"]);
  });

  it("reports the coarse result type", () => {
    const types = ['prop("Name")', "1", "true", "today()", "[1]", 'first(prop("Assignee"))', "empty"].map((s) => {
      const c = compile(s, SCHEMA);
      return c.ok ? c.value.resultType : c.error.code;
    });
    expect(types).toEqual(["text", "number", "boolean", "date", "list", "text", "text"]);
  });

  it.each([
    ['prop("Nope")', "unknown_property"],
    ['prop("budget")', "unknown_property"],
    ['1 + "a" - 2', "type_mismatch"],
    ["1 + true", "type_mismatch"],
    ['if(1, 2, 3)', "type_mismatch"],
    ['if(true, 1, "a")', "type_mismatch"],
    ['ifs(true, 1, false, "a", 3)', "type_mismatch"],
    ['ifs(true, 1, false, 2)', "arity"],
    ['upper(1)', "type_mismatch"],
    ['sum(prop("Tags"))', "type_mismatch"],
    ['length(1)', "type_mismatch"],
    ['[1, "a"]', "type_mismatch"],
    ['1 < "a"', "type_mismatch"],
    ["1 == true", "type_mismatch"],
    ["-\"a\"", "type_mismatch"],
    ['not 1', "type_mismatch"],
    ['true and 1', "type_mismatch"],
    ['"a" + [1]', "type_mismatch"],
    ['dateAdd(1, 1, "days")', "type_mismatch"],
    ['name(prop("Project"))', "type_mismatch"],
    ['title(first(prop("Assignee")))', "type_mismatch"],
    ['concat("a", [1])', "type_mismatch"],
    ["if(true, 1)", "arity"],
    ["now(1)", "arity"],
    ["round()", "arity"],
    ['substring("a")', "arity"],
  ])("refuses %s with %s", (src, code) => {
    expect(compileError(src)).toBe(code);
  });

  it("names the property for prop() of a missing name, at its column", () => {
    const c = compile('1 + prop("Gone")', SCHEMA);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.error).toMatchObject({ code: "unknown_property", at: 4 });
  });

  it("resolves prop() to ids, so a renamed property keeps working from the typed AST", () => {
    const p = parse('prop("Budget")');
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const c = check(p.value, { properties: [{ id: "p_x", name: "Budget", type: T.number }] });
    expect(c.ok && c.value.ast).toMatchObject({ k: "prop", id: "p_x" });
  });

  it("produces a typed AST that survives JSON", () => {
    const c = compile('if(prop("Done"), "x", upper(prop("Name")))', SCHEMA);
    expect(c.ok).toBe(true);
    if (c.ok) expect(JSON.parse(JSON.stringify(c.value))).toEqual(c.value);
  });
});

describe("tokenize", () => {
  it("colours names, calls, properties and errors without throwing", () => {
    const src = 'if(prop("Due") > now(), "late", empty) & 1';
    const kinds = tokenize(src).map((t) => `${t.kind}:${src.slice(t.start, t.end)}`);
    expect(kinds).toEqual([
      "function:if",
      "punctuation:(",
      "function:prop",
      "punctuation:(",
      'property:"Due"',
      "punctuation:)",
      "operator:>",
      "function:now",
      "punctuation:(",
      "punctuation:)",
      "punctuation:,",
      'string:"late"',
      "punctuation:,",
      "keyword:empty",
      "punctuation:)",
      "error:&",
      "number:1",
    ]);
  });
});
