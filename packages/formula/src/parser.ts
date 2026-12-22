/**
 * The recursive-descent parser for the grammar in design §1.5. It counts
 * nodes and depth as it builds, and bounds its own nesting, so no input can
 * make it recurse past the limits.
 */
import { lex, type Token } from "./lexer.js";
import { FUNCTIONS, UNSUPPORTED } from "./functions.js";
import { FormulaFault, LIMITS, type BinOp, type Node, type Result } from "./types.js";

const COMPARE = new Set(["==", "!=", "<", "<=", ">", ">="]);

/** Binary operators of one precedence level share a number. */
const LEVEL: Record<BinOp, number> = { or: 0, and: 1, "==": 2, "!=": 2, "<": 2, "<=": 2, ">": 2, ">=": 2, "+": 3, "-": 3, "*": 4, "/": 4, "%": 4, "^": 5 };

/** A token as an error message quotes it: short. */
function quote(t: Token): string {
  return t.text.length > 24 ? `${t.text.slice(0, 24)}…` : t.text;
}

class Parser {
  private i = 0;
  private nodes = 0;
  private nest = 0;
  private readonly depth = new WeakMap<Node, number>();

  constructor(private readonly toks: Token[]) {}

  private peek(offset = 0): Token {
    return this.toks[Math.min(this.i + offset, this.toks.length - 1)] as Token;
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind === "error") throw new FormulaFault("syntax", t.message ?? "Unexpected input", t.start);
    if (this.i < this.toks.length - 1) this.i++;
    return t;
  }

  private is(text: string, kinds: Array<Token["kind"]> = ["op", "punct"]): boolean {
    const t = this.peek();
    return kinds.includes(t.kind) && t.text === text;
  }

  private isWord(word: string): boolean {
    return this.is(word, ["name"]);
  }

  private expect(text: string): Token {
    const t = this.peek();
    if (t.kind === "error") this.next();
    if (t.text !== text || t.kind === "string") {
      throw new FormulaFault("syntax", t.kind === "eof" ? `Expected “${text}” at the end` : `Expected “${text}”, found “${quote(t)}”`, t.start);
    }
    return this.next();
  }

  private make<N extends Node>(n: N, children: Node[]): N {
    if (++this.nodes > LIMITS.nodes) throw new FormulaFault("too_complex", `A formula has at most ${LIMITS.nodes} parts`, n.at);
    // A left-leaning chain of one level (a + b + c …) counts as one level deep:
    // it is a list written with operators, and nothing recurses into it unbounded.
    const chained = (c: Node) => n.k === "bin" && c === n.l && c.k === "bin" && LEVEL[c.op] === LEVEL[n.op];
    const d = children.reduce((m, c) => Math.max(m, (this.depth.get(c) ?? 1) + (chained(c) ? 0 : 1)), 1);
    if (d > LIMITS.depth) throw new FormulaFault("too_deep", `A formula nests at most ${LIMITS.depth} levels`, n.at);
    this.depth.set(n, d);
    return n;
  }

  private enter(at: number): void {
    if (++this.nest > LIMITS.depth) throw new FormulaFault("too_deep", `A formula nests at most ${LIMITS.depth} levels`, at);
  }

  private leave(): void {
    this.nest--;
  }

  formula(): Node {
    if (this.peek().kind === "eof") throw new FormulaFault("syntax", "The formula is empty", 0);
    const e = this.expr();
    const t = this.peek();
    if (t.kind !== "eof") {
      if (t.kind === "error") this.next();
      throw new FormulaFault("syntax", `Unexpected “${quote(t)}”`, t.start);
    }
    return e;
  }

  private expr(): Node {
    return this.or();
  }

  private binary(op: BinOp, l: Node, r: Node, at: number): Node {
    return this.make({ k: "bin", op, l, r, at }, [l, r]);
  }

  private or(): Node {
    let l = this.and();
    while (this.isWord("or") || this.is("||")) {
      const at = this.next().start;
      l = this.binary("or", l, this.and(), at);
    }
    return l;
  }

  private and(): Node {
    let l = this.not();
    while (this.isWord("and") || this.is("&&")) {
      const at = this.next().start;
      l = this.binary("and", l, this.not(), at);
    }
    return l;
  }

  private not(): Node {
    if (this.isWord("not") || this.is("!")) {
      const at = this.next().start;
      this.enter(at);
      const arg = this.not();
      this.leave();
      return this.make({ k: "unary", op: "not", arg, at }, [arg]);
    }
    return this.compare();
  }

  private compare(): Node {
    const l = this.sum();
    const t = this.peek();
    if (t.kind === "op" && COMPARE.has(t.text)) {
      this.next();
      const out = this.binary(t.text as BinOp, l, this.sum(), t.start);
      const u = this.peek();
      if (u.kind === "op" && COMPARE.has(u.text)) throw new FormulaFault("syntax", "Join comparisons with and", u.start);
      return out;
    }
    return l;
  }

  private sum(): Node {
    let l = this.term();
    while (this.is("+") || this.is("-")) {
      const t = this.next();
      l = this.binary(t.text as BinOp, l, this.term(), t.start);
    }
    return l;
  }

  private term(): Node {
    let l = this.unary();
    while (this.is("*") || this.is("/") || this.is("%")) {
      const t = this.next();
      l = this.binary(t.text as BinOp, l, this.unary(), t.start);
    }
    return l;
  }

  private unary(): Node {
    if (this.is("-")) {
      const at = this.next().start;
      this.enter(at);
      const arg = this.unary();
      this.leave();
      return this.make({ k: "unary", op: "-", arg, at }, [arg]);
    }
    return this.power();
  }

  private power(): Node {
    const base = this.postfix();
    if (this.is("^")) {
      const at = this.next().start;
      this.enter(at);
      const exp = this.unary();
      this.leave();
      return this.binary("^", base, exp, at);
    }
    return base;
  }

  private postfix(): Node {
    let e = this.primary();
    while (this.is(".")) {
      this.next();
      const name = this.peek();
      if (name.kind !== "name") throw new FormulaFault("syntax", "Expected a function name after “.”", name.start);
      this.next();
      if (name.text === "prop") throw new FormulaFault("unsupported", "A formula cannot walk through a relation; use a rollup", name.start);
      this.checkFunction(name);
      const args = this.args(")", this.expect("(").start);
      e = this.make({ k: "call", fn: name.text, args: [e, ...args], at: name.start }, [e, ...args]);
    }
    return e;
  }

  private checkFunction(name: Token): void {
    const why = UNSUPPORTED.get(name.text);
    if (why !== undefined) throw new FormulaFault("unsupported", why, name.start);
    if (!FUNCTIONS.has(name.text)) throw new FormulaFault("unknown_function", `There is no function “${quote(name)}”`, name.start);
  }

  private args(close: string, at: number): Node[] {
    this.enter(at);
    const out: Node[] = [];
    if (!this.is(close)) {
      for (;;) {
        out.push(this.expr());
        if (!this.is(",")) break;
        this.next();
      }
    }
    this.expect(close);
    this.leave();
    return out;
  }

  private primary(): Node {
    const t = this.peek();
    switch (t.kind) {
      case "number":
        this.next();
        return this.make({ k: "num", v: t.value as number, at: t.start }, []);
      case "string":
        this.next();
        return this.make({ k: "str", v: t.value as string, at: t.start }, []);
      case "name":
        return this.name(t);
      case "punct":
        if (t.text === "[") {
          this.next();
          const items = this.args("]", t.start);
          return this.make({ k: "list", items, at: t.start }, items);
        }
        if (t.text === "(") {
          this.next();
          this.enter(t.start);
          const e = this.expr();
          this.expect(")");
          this.leave();
          return e;
        }
        break;
      case "error":
        this.next();
        break;
      case "eof":
        throw new FormulaFault("syntax", "The formula ends too soon", t.start);
      default:
        break;
    }
    throw new FormulaFault("syntax", `Unexpected “${quote(t)}”`, t.start);
  }

  private name(t: Token): Node {
    const callNext = this.peek(1).kind === "punct" && this.peek(1).text === "(";
    if (t.text === "true" || t.text === "false") {
      this.next();
      return this.make({ k: "bool", v: t.text === "true", at: t.start }, []);
    }
    if (t.text === "empty" && !callNext) {
      this.next();
      return this.make({ k: "empty", at: t.start }, []);
    }
    if (t.text === "prop") {
      this.next();
      this.expect("(");
      const s = this.peek();
      if (s.kind !== "string") throw new FormulaFault("syntax", "prop() takes a property name in quotes", s.start);
      this.next();
      this.expect(")");
      return this.make({ k: "prop", name: s.value as string, at: t.start }, []);
    }
    const why = UNSUPPORTED.get(t.text);
    if (why !== undefined) throw new FormulaFault("unsupported", why, t.start);
    if (!callNext) {
      if (t.text === "and" || t.text === "or") throw new FormulaFault("syntax", `“${t.text}” needs a value before it`, t.start);
      throw new FormulaFault("syntax", `Unknown name “${quote(t)}”: read a property with prop("${quote(t)}")`, t.start);
    }
    this.checkFunction(t);
    this.next();
    const args = this.args(")", this.expect("(").start);
    return this.make({ k: "call", fn: t.text, args, at: t.start }, args);
  }
}

/** Parses formula source into an AST, or a positioned error. Never throws. */
export function parse(source: string): Result<Node> {
  if (source.length > LIMITS.sourceChars) {
    return { ok: false, error: { code: "source_too_long", message: `A formula is at most ${LIMITS.sourceChars} characters`, at: LIMITS.sourceChars } };
  }
  try {
    return { ok: true, value: new Parser(lex(source)).formula() };
  } catch (e) {
    if (e instanceof FormulaFault) return { ok: false, error: { code: e.code, message: e.message, at: e.at } };
    throw e;
  }
}
