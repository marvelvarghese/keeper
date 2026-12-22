/**
 * The formula language's shared shapes: values, static types, the AST, errors
 * and limits. Nothing here touches a host object: a value is a closed tagged
 * union, and the AST is plain JSON.
 */

/** The limits of design §1.5, the same on server and browser. */
export const LIMITS = {
  /** Characters of source. */
  sourceChars: 2000,
  /** Nodes in the AST. */
  nodes: 500,
  /** Depth of the AST, and of nesting while parsing. */
  depth: 32,
  /** Evaluation steps per row. */
  steps: 10_000,
  /** Characters in any text value. */
  textChars: 2000,
  /** Items in any list value. */
  listItems: 1000,
  /** The most `repeat()` may repeat. */
  repeat: 100,
} as const;

/** A runtime value. Dates are UTC epoch milliseconds. */
export type Value =
  | { t: "empty" }
  | { t: "number"; v: number }
  | { t: "text"; v: string }
  | { t: "boolean"; v: boolean }
  | { t: "date"; start: number; end: number | null; time: boolean }
  | { t: "person"; id: string; name: string; email: string }
  | { t: "page"; id: string; title: string }
  | { t: "list"; items: Value[] };

export type DateValue = Extract<Value, { t: "date" }>;

/** A static type. `any` is what an unknown list element checks as. */
export type FType =
  | { k: "number" }
  | { k: "text" }
  | { k: "boolean" }
  | { k: "date" }
  | { k: "person" }
  | { k: "page" }
  | { k: "empty" }
  | { k: "any" }
  | { k: "list"; of: FType };

export type ScalarKind = Exclude<FType["k"], "list">;

/** The coarse result type stored with a formula property (design §1.1). */
export type ResultType = "number" | "text" | "boolean" | "date" | "list";

export type BinOp = "or" | "and" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" | "%" | "^";

/** An AST node. `at` is the character offset it starts at. */
export type Node =
  | { k: "num"; v: number; at: number }
  | { k: "str"; v: string; at: number }
  | { k: "bool"; v: boolean; at: number }
  | { k: "empty"; at: number }
  | { k: "prop"; name: string; id?: string; at: number }
  | { k: "call"; fn: string; args: Node[]; at: number }
  | { k: "list"; items: Node[]; at: number }
  | { k: "unary"; op: "-" | "not"; arg: Node; at: number }
  | { k: "bin"; op: BinOp; l: Node; r: Node; at: number };

export type FormulaErrorCode =
  // parse
  | "syntax"
  | "unknown_function"
  | "unsupported"
  | "source_too_long"
  | "too_complex"
  | "too_deep"
  // check
  | "unknown_property"
  | "type_mismatch"
  | "arity"
  // evaluate
  | "step_limit"
  | "text_too_long"
  | "list_too_long"
  | "div_zero"
  | "invalid_argument";

export interface FormulaError {
  code: FormulaErrorCode;
  message: string;
  /** Character offset in the source. */
  at: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: FormulaError };

/** One property a formula may read, as `check` sees it. */
export interface SchemaProperty {
  id: string;
  name: string;
  type: FType;
  /** A formula property that is itself volatile. */
  volatile?: boolean;
}

export interface Schema {
  properties: readonly SchemaProperty[];
}

/** The output of `check`: what `evaluate` runs. Plain JSON. */
export interface TypedFormula {
  ast: Node;
  type: FType;
  resultType: ResultType;
  volatile: boolean;
  /** Property ids read, in first-use order. */
  dependsOn: string[];
}

/** An error raised inside the parser, checker or evaluator. */
export class FormulaFault extends Error {
  constructor(
    readonly code: FormulaErrorCode,
    message: string,
    readonly at: number = 0,
  ) {
    super(message);
    this.name = "FormulaFault";
  }
}

export const T = {
  number: { k: "number" } as FType,
  text: { k: "text" } as FType,
  boolean: { k: "boolean" } as FType,
  date: { k: "date" } as FType,
  person: { k: "person" } as FType,
  page: { k: "page" } as FType,
  empty: { k: "empty" } as FType,
  any: { k: "any" } as FType,
  list: (of: FType): FType => ({ k: "list", of }),
};

export function typeName(t: FType): string {
  return t.k === "list" ? `list of ${typeName(t.of)}` : t.k;
}
