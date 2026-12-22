/**
 * The type checker: resolves prop("Name") to a property id, types every node,
 * and reports the result type, whether the formula is volatile, and the
 * properties it reads.
 */
import { FUNCTIONS, unify } from "./functions.js";
import { parse } from "./parser.js";
import { FormulaFault, T, typeName, type FType, type Node, type ResultType, type Result, type Schema, type TypedFormula } from "./types.js";

function coarse(t: FType): ResultType {
  switch (t.k) {
    case "number":
    case "text":
    case "boolean":
    case "date":
    case "list":
      return t.k;
    default:
      return "text";
  }
}

function is(t: FType, ...ks: Array<FType["k"]>): boolean {
  return t.k === "any" || t.k === "empty" || ks.includes(t.k);
}

class Checker {
  volatile = false;
  readonly deps: string[] = [];
  private readonly byName: Map<string, Schema["properties"][number]>;

  constructor(schema: Schema) {
    this.byName = new Map(schema.properties.map((p) => [p.name, p]));
  }

  node(n: Node): { n: Node; t: FType } {
    switch (n.k) {
      case "num":
        return { n, t: T.number };
      case "str":
        return { n, t: T.text };
      case "bool":
        return { n, t: T.boolean };
      case "empty":
        return { n, t: T.empty };
      case "prop": {
        const p = this.byName.get(n.name);
        if (p === undefined) throw new FormulaFault("unknown_property", `There is no property “${n.name.slice(0, 100)}”`, n.at);
        if (!this.deps.includes(p.id)) this.deps.push(p.id);
        if (p.volatile === true) this.volatile = true;
        return { n: { k: "prop", name: n.name, id: p.id, at: n.at }, t: p.type };
      }
      case "list": {
        const items = n.items.map((x) => this.node(x));
        let of: FType = T.empty;
        for (const [i, x] of items.entries()) {
          const u = unify(of, x.t);
          if (u === null) throw new FormulaFault("type_mismatch", `A list holds one type, not ${typeName(of)} and ${typeName(x.t)}`, n.items[i]?.at ?? n.at);
          of = u;
        }
        return { n: { k: "list", items: items.map((x) => x.n), at: n.at }, t: T.list(of.k === "empty" ? T.any : of) };
      }
      case "unary": {
        const a = this.node(n.arg);
        const want = n.op === "-" ? "number" : "boolean";
        if (!is(a.t, want)) throw new FormulaFault("type_mismatch", `${n.op === "-" ? "-" : "not"} expects ${want}, not ${typeName(a.t)}`, n.at);
        return { n: { ...n, arg: a.n }, t: want === "number" ? T.number : T.boolean };
      }
      case "bin":
        return this.bin(n);
      case "call":
        return this.call(n);
    }
  }

  private bin(n: Extract<Node, { k: "bin" }>): { n: Node; t: FType } {
    const l = this.node(n.l);
    const r = this.node(n.r);
    const out = { ...n, l: l.n, r: r.n };
    const fail = (what: string): never => {
      throw new FormulaFault("type_mismatch", `${n.op} ${what}, not ${typeName(l.t)} and ${typeName(r.t)}`, n.at);
    };
    switch (n.op) {
      case "and":
      case "or":
        if (!is(l.t, "boolean") || !is(r.t, "boolean")) fail("joins booleans");
        return { n: out, t: T.boolean };
      case "==":
      case "!=":
        if (unify(l.t, r.t) === null) fail("compares values of one type");
        return { n: out, t: T.boolean };
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const u = unify(l.t, r.t);
        if (u === null || !is(u, "number", "text", "date", "boolean")) fail("compares numbers, text or dates of one type");
        return { n: out, t: T.boolean };
      }
      case "+":
        if (is(l.t, "number") && is(r.t, "number")) return { n: out, t: l.t.k === "number" || r.t.k === "number" ? T.number : T.any };
        if (l.t.k === "text" || r.t.k === "text") {
          if (l.t.k === "list" || r.t.k === "list") fail("joins text with numbers, text, booleans or dates");
          return { n: out, t: T.text };
        }
        return fail("adds numbers or joins text");
      default:
        if (!is(l.t, "number") || !is(r.t, "number")) fail("works on numbers");
        return { n: out, t: T.number };
    }
  }

  private call(n: Extract<Node, { k: "call" }>): { n: Node; t: FType } {
    const def = FUNCTIONS.get(n.fn);
    if (def === undefined) throw new FormulaFault("unknown_function", `There is no function “${n.fn}”`, n.at);
    if (n.args.length < def.min || n.args.length > def.max) {
      const want = def.min === def.max ? `${def.min}` : def.max > 10 ? `at least ${def.min}` : `${def.min} to ${def.max}`;
      throw new FormulaFault("arity", `${n.fn}() takes ${want} argument${def.max === 1 && def.min === 1 ? "" : "s"}`, n.at);
    }
    if (def.volatile === true) this.volatile = true;
    const args = n.args.map((a) => this.node(a));
    const t = def.type(
      args.map((a) => a.t),
      n.args.map((a) => a.at),
    );
    return { n: { k: "call", fn: n.fn, args: args.map((a) => a.n), at: n.at }, t };
  }
}

/** Types a parsed formula against the database's properties. Never throws. */
export function check(ast: Node, schema: Schema): Result<TypedFormula> {
  try {
    const c = new Checker(schema);
    const { n, t } = c.node(ast);
    return { ok: true, value: { ast: n, type: t, resultType: coarse(t), volatile: c.volatile, dependsOn: c.deps } };
  } catch (e) {
    if (e instanceof FormulaFault) return { ok: false, error: { code: e.code, message: e.message, at: e.at } };
    throw e;
  }
}

/** parse, then check. */
export function compile(source: string, schema: Schema): Result<TypedFormula> {
  const p = parse(source);
  return p.ok ? check(p.value, schema) : p;
}
