import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compile, evaluate, LIMITS, parse, T, type TypedFormula, type Value } from "../index.js";
import { SCHEMA, runError, val } from "./helpers.js";

function parseCode(src: string): string | null {
  const p = parse(src);
  return p.ok ? null : p.error.code;
}

const thousand = { t: "list" as const, items: Array.from({ length: 1000 }, (_, i): Value => ({ t: "number", v: i })) };

describe("limits", () => {
  it("refuses source over 2,000 characters", () => {
    expect(parseCode(`"${"a".repeat(1998)}"`)).toBeNull();
    expect(parseCode(`"${"a".repeat(1999)}"`)).toBe("source_too_long");
  });

  it("refuses more than 500 nodes", () => {
    // n ones joined by + make 2n - 1 nodes.
    expect(parseCode(Array(250).fill("1").join("+"))).toBeNull(); // 499 nodes, a chain is one level
    expect(parseCode(Array(251).fill("1").join("+"))).toBe("too_complex");
    const flat = (n: number) => `[${Array(n).fill("1").join(",")}]`;
    expect(parseCode(flat(499))).toBeNull();
    expect(parseCode(flat(500))).toBe("too_complex");
  });

  it("refuses an AST deeper than 32, before recursing into it", () => {
    expect(parseCode(`${"(".repeat(32)}1${")".repeat(32)}`)).toBeNull();
    expect(parseCode(`${"(".repeat(33)}1${")".repeat(33)}`)).toBe("too_deep");
    expect(parseCode(`${"(".repeat(900)}1${")".repeat(900)}`)).toBe("too_deep");
    expect(parseCode(`${"-".repeat(1990)}1`)).toBe("too_deep");
    expect(parseCode(`${"not ".repeat(400)}true`)).toBe("too_deep");
    expect(parseCode(`${"[".repeat(500)}${"]".repeat(500)}`)).toBe("too_deep");
    expect(parseCode(`${"abs(".repeat(300)}1${")".repeat(300)}`)).toBe("too_deep");
    expect(parseCode(Array(40).fill("2").join("^"))).toBe("too_deep"); // ^ nests to the right
    expect(parseCode(`${"1 - (".repeat(40)}1${")".repeat(40)}`)).toBe("too_deep");
    expect(parseCode(Array(100).fill("1").join(" + ") + " * 2")).toBeNull();
  });

  it("stops a run past 10,000 steps with step_limit, quickly", () => {
    // Sorting a 1,000-item list costs ~2,500 steps; five sorts pass the budget.
    const c = compile(Array(5).fill('count(sort(prop("Scores")))').join(" + "), SCHEMA);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const started = Date.now();
    expect(evaluate(c.value, { p_scores: thousand }).error).toBe("step_limit");
    expect(Date.now() - started).toBeLessThan(500);
    expect(evaluate(c.value, { p_scores: { t: "list", items: [{ t: "number", v: 1 }] } }).value).toEqual({ t: "number", v: 5 });
  });

  it("counts steps over list arguments from the row", () => {
    const c = compile('sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores")) + sum(prop("Scores"))', SCHEMA);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(evaluate(c.value, { p_scores: thousand }).error).toBe("step_limit");
    expect(evaluate(c.value, { p_scores: { t: "list", items: [{ t: "number", v: 1 }] } }).value).toEqual({ t: "number", v: 11 });
  });

  it("caps text at 2,000 characters and lists at 1,000 items", () => {
    expect(val('length(repeat(repeat("a", 20), 100))')).toBe(2000);
    expect(runError('repeat(repeat("a", 20), 100) + "a"')).toBe("text_too_long");
    const c = compile('concat(prop("Scores"), prop("Scores"))', SCHEMA);
    expect(c.ok && evaluate(c.value, { p_scores: { t: "list", items: thousand.items.slice(0, 600) } }).error).toBe("list_too_long");
    expect(c.ok && evaluate(c.value, { p_scores: { t: "list", items: thousand.items.slice(0, 500) } }).error).toBeNull();
    expect(runError('replaceAll(repeat("a", 100), "a", repeat("b", 50))')).toBe("text_too_long");
    expect(runError('join([repeat("abcdefghij", 100), repeat("abcdefghij", 100)], "-")')).toBe("text_too_long");
  });

  it("refuses repeat() past 100", () => {
    expect(runError('repeat("a", 101)')).toBe("invalid_argument");
    expect(LIMITS.repeat).toBe(100);
  });

  it("never throws from evaluate, whatever the row holds", () => {
    const c = compile('upper(prop("Name")) + format(prop("Budget") * 2)', SCHEMA);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const weird: Array<Record<string, Value>> = [
      {},
      { p_name: { t: "number", v: 3 } },
      { p_num: { t: "text", v: "x" } },
      { p_name: { t: "text", v: "x".repeat(5000) } },
      Object.create(null) as Record<string, Value>,
    ];
    for (const row of weird) {
      expect(() => evaluate(c.value, row)).not.toThrow();
    }
    expect(evaluate(c.value, { p_name: { t: "number", v: 3 } }).error).toBe("type_mismatch");
  });

  it("does not read inherited keys of the row", () => {
    const f: TypedFormula = { ast: { k: "prop", name: "x", id: "toString", at: 0 }, type: T.number, resultType: "number", volatile: false, dependsOn: [] };
    expect(evaluate(f, {}).value).toEqual({ t: "empty" });
  });
});

describe("the sandbox", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const srcDir = join(here, "..");
  const sources = readdirSync(srcDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => ({ f, text: readFileSync(join(srcDir, f), "utf8") }));

  it("reads its own sources", () => {
    expect(sources.map((s) => s.f)).toEqual(expect.arrayContaining(["parser.ts", "evaluate.ts", "functions.ts"]));
  });

  it.each([
    ["eval(", /\beval\s*\(/],
    ["new Function", /\bnew\s+Function\b/],
    ["Function(", /(?<![.\w])Function\s*\(/],
    ["RegExp", /\bRegExp\b/],
    ["import()", /\bimport\s*\(/],
    ["fetch", /\bfetch\s*\(/],
    ["globalThis", /\bglobalThis\b/],
  ])("contains no %s", (_name, pattern) => {
    for (const { f, text } of sources) expect(`${f}: ${pattern.test(text)}`).toBe(`${f}: false`);
  });

  it("imports nothing outside the package", () => {
    for (const { f, text } of sources) {
      const imports = [...text.matchAll(/^import[^"]*"([^"]+)"/gm)].map((m) => m[1]);
      for (const i of imports) expect(`${f} → ${i}`).toMatch(/→ \.\//);
    }
    const pkg = JSON.parse(readFileSync(join(srcDir, "..", "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies ?? {}).toEqual({});
  });
});
