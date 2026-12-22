/**
 * The interpreter: a tree walk over a checked AST. It reads only the row
 * values it is given, calls only functions from the allow-list, and counts
 * steps so every run ends. A fault yields empty with its error code.
 */
import { FUNCTIONS, type Ctx } from "./functions.js";
import { EMPTY, admit, asBool, asNum, bool, compare, equals, format, isEmpty, num, text, weight } from "./values.js";
import { FormulaFault, LIMITS, type FormulaErrorCode, type Node, type TypedFormula, type Value } from "./types.js";

export interface EvaluateOptions {
  /** Epoch milliseconds for now() and today(); defaults to the clock. */
  now?: number;
}

export interface Evaluation {
  value: Value;
  /** Null, or why the value is empty. */
  error: FormulaErrorCode | null;
}

/** A row's values by property id. A missing id reads as empty. */
export type Row = Readonly<Record<string, Value | undefined>>;

class Interpreter implements Ctx {
  private steps = 0;
  private readonly read = new Map<string, Value>();

  constructor(
    private readonly row: Row,
    readonly now: number,
  ) {}

  tick(n: number): void {
    this.steps += n;
    if (this.steps > LIMITS.steps) throw new FormulaFault("step_limit", `A formula runs at most ${LIMITS.steps} steps per row`);
  }

  walk(n: Node, depth: number): Value {
    this.tick(1);
    if (depth > LIMITS.nodes) throw new FormulaFault("too_deep", "The formula nests too deeply");
    switch (n.k) {
      case "num":
        return num(n.v);
      case "str":
        return text(n.v);
      case "bool":
        return bool(n.v);
      case "empty":
        return EMPTY;
      case "prop": {
        if (n.id === undefined) throw new FormulaFault("unknown_property", "The formula was not checked");
        const cached = this.read.get(n.id);
        if (cached !== undefined) return cached;
        const raw = Object.prototype.hasOwnProperty.call(this.row, n.id) ? this.row[n.id] : undefined;
        const budget = { n: LIMITS.listItems + 1 };
        const v = raw === undefined ? EMPTY : admit(raw, budget);
        this.tick(LIMITS.listItems + 1 - budget.n);
        this.read.set(n.id, v);
        return v;
      }
      case "list": {
        if (n.items.length > LIMITS.listItems) throw new FormulaFault("list_too_long", `A list holds at most ${LIMITS.listItems} items`);
        return { t: "list", items: n.items.map((x) => this.walk(x, depth + 1)) };
      }
      case "unary": {
        const a = this.walk(n.arg, depth + 1);
        if (n.op === "not") return bool(!asBool(a));
        const x = asNum(a);
        return x === null ? EMPTY : num(-x);
      }
      case "bin":
        return this.bin(n, depth);
      case "call":
        return this.call(n, depth);
    }
  }

  private bin(n: Extract<Node, { k: "bin" }>, depth: number): Value {
    if (n.op === "and") return bool(asBool(this.walk(n.l, depth + 1)) && asBool(this.walk(n.r, depth + 1)));
    if (n.op === "or") return bool(asBool(this.walk(n.l, depth + 1)) || asBool(this.walk(n.r, depth + 1)));
    const l = this.walk(n.l, depth + 1);
    const r = this.walk(n.r, depth + 1);
    if (n.op === "==" || n.op === "!=" || n.op === "<" || n.op === "<=" || n.op === ">" || n.op === ">=") this.tick(weight(l) + weight(r));
    switch (n.op) {
      case "==":
        return bool(equals(l, r));
      case "!=":
        return bool(!equals(l, r));
      case "<":
      case "<=":
      case ">":
      case ">=": {
        if (isEmpty(l) || isEmpty(r) || l.t !== r.t) return bool(false);
        const c = compare(l, r);
        return bool(n.op === "<" ? c < 0 : n.op === "<=" ? c <= 0 : n.op === ">" ? c > 0 : c >= 0);
      }
      case "+":
        if (l.t === "text" || r.t === "text") {
          const a = format(l);
          const b = format(r);
          if (a.length + b.length > LIMITS.textChars) throw new FormulaFault("text_too_long", `Text is longer than ${LIMITS.textChars} characters`);
          return text(a + b);
        }
        break;
      default:
        break;
    }
    const a = asNum(l);
    const b = asNum(r);
    if (a === null || b === null) return EMPTY;
    switch (n.op) {
      case "+":
        return num(a + b);
      case "-":
        return num(a - b);
      case "*":
        return num(a * b);
      case "/":
        if (b === 0) throw new FormulaFault("div_zero", "Division by zero");
        return num(a / b);
      case "%":
        if (b === 0) throw new FormulaFault("div_zero", "Division by zero");
        return num(a % b);
      case "^":
        return num(a ** b);
      default:
        return EMPTY;
    }
  }

  private call(n: Extract<Node, { k: "call" }>, depth: number): Value {
    const def = FUNCTIONS.get(n.fn);
    if (def === undefined) throw new FormulaFault("unknown_function", `There is no function “${n.fn}”`);
    if (n.fn === "if") {
      const [c, a, b] = n.args as [Node, Node, Node];
      return this.walk(asBool(this.walk(c, depth + 1)) ? a : b, depth + 1);
    }
    if (n.fn === "ifs") {
      for (let i = 0; i + 1 < n.args.length; i += 2) {
        if (asBool(this.walk(n.args[i] as Node, depth + 1))) return this.walk(n.args[i + 1] as Node, depth + 1);
      }
      return this.walk(n.args[n.args.length - 1] as Node, depth + 1);
    }
    return def.run(
      n.args.map((a) => this.walk(a, depth + 1)),
      this,
    );
  }
}

/** Runs a checked formula over one row. Never throws for any input or row. */
export function evaluate(formula: TypedFormula, row: Row, opts: EvaluateOptions = {}): Evaluation {
  try {
    return conform(new Interpreter(row, opts.now ?? Date.now()).walk(formula.ast, 0), formula.resultType);
  } catch (e) {
    if (e instanceof FormulaFault) return { value: EMPTY, error: e.code };
    // A safety net only: whatever else goes wrong is an empty value, never a throw.
    return { value: EMPTY, error: e instanceof RangeError ? "step_limit" : "type_mismatch" };
  }
}

/** The value as its stored result type: a person, page or list where text is stored is written as text. */
function conform(value: Value, resultType: TypedFormula["resultType"]): Evaluation {
  if (value.t === "empty" || value.t === resultType) return { value, error: null };
  if (resultType === "text") return { value: text(format(value)), error: null };
  return { value: EMPTY, error: "type_mismatch" };
}
