/**
 * The tokenizer. The parser reads its output, and the app colours the editor
 * with `tokenize`, which never throws.
 */

export type TokenKind = "number" | "string" | "name" | "op" | "punct" | "error" | "eof";

export interface Token {
  kind: TokenKind;
  /** The source text of the token. */
  text: string;
  start: number;
  end: number;
  /** A number's value, or a string's unescaped text. */
  value?: number | string;
  /** Why an `error` token is one. */
  message?: string;
}

const OPS2 = ["==", "!=", "<=", ">=", "&&", "||"];
const OPS1 = "<>+-*/%^!";
const PUNCT = "(),.[]";

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}
function isLetter(c: string | undefined): boolean {
  return c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"));
}
function isSpace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

/** Splits source into tokens, ending with one `eof`. Bad input becomes `error` tokens. */
export function lex(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (isSpace(c)) {
      i++;
      continue;
    }
    const start = i;
    if (isDigit(c)) {
      while (isDigit(src[i])) i++;
      if (src[i] === "." && isDigit(src[i + 1])) {
        i++;
        while (isDigit(src[i])) i++;
      }
      if (src[i] === "e" || src[i] === "E") {
        let j = i + 1;
        if (src[j] === "+" || src[j] === "-") j++;
        if (isDigit(src[j])) {
          while (isDigit(src[j])) j++;
          i = j;
        }
      }
      const text = src.slice(start, i);
      const value = Number(text);
      if (Number.isFinite(value)) out.push({ kind: "number", text, start, end: i, value });
      else out.push({ kind: "error", text, start, end: i, message: "Number too large" });
      continue;
    }
    if (isLetter(c)) {
      while (isLetter(src[i]) || isDigit(src[i]) || src[i] === "_") i++;
      out.push({ kind: "name", text: src.slice(start, i), start, end: i });
      continue;
    }
    if (c === '"') {
      i++;
      let value = "";
      let bad: string | null = null;
      let closed = false;
      while (i < src.length) {
        const d = src[i] as string;
        if (d === '"') {
          i++;
          closed = true;
          break;
        }
        if (d === "\\") {
          const e = src[i + 1];
          if (e === '"' || e === "\\") value += e;
          else if (e === "n") value += "\n";
          else if (e === "t") value += "\t";
          else bad ??= "Unknown escape in text";
          i += 2;
          continue;
        }
        value += d;
        i++;
      }
      const text = src.slice(start, Math.min(i, src.length));
      if (!closed) out.push({ kind: "error", text, start, end: i, message: "Text is missing its closing quote" });
      else if (bad !== null) out.push({ kind: "error", text, start, end: i, message: bad });
      else out.push({ kind: "string", text, start, end: i, value });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) {
      out.push({ kind: "op", text: two, start, end: i + 2 });
      i += 2;
      continue;
    }
    if (OPS1.includes(c)) {
      out.push({ kind: "op", text: c, start, end: i + 1 });
      i++;
      continue;
    }
    if (PUNCT.includes(c)) {
      out.push({ kind: "punct", text: c, start, end: i + 1 });
      i++;
      continue;
    }
    const message = c === "=" ? "Use == to compare" : c === "&" ? "Use && or and" : c === "|" ? "Use || or or" : `Unexpected “${c}”`;
    out.push({ kind: "error", text: c, start, end: i + 1, message });
    i++;
  }
  out.push({ kind: "eof", text: "", start: src.length, end: src.length });
  return out;
}

export type HighlightKind = "number" | "string" | "keyword" | "function" | "property" | "operator" | "punctuation" | "name" | "error";

const KEYWORDS = new Set(["true", "false", "empty", "and", "or", "not"]);

/** Tokens for syntax colouring: `function` is a name followed by `(`, `property` the string inside `prop(…)`. */
export function tokenize(src: string): Array<{ kind: HighlightKind; start: number; end: number }> {
  const toks = lex(src.slice(0, 20_000)).filter((t) => t.kind !== "eof");
  return toks.map((t, i) => {
    const next = toks[i + 1];
    const prev = toks[i - 1];
    const prev2 = toks[i - 2];
    let kind: HighlightKind;
    switch (t.kind) {
      case "number":
        kind = "number";
        break;
      case "string":
        kind = prev?.text === "(" && prev2?.text === "prop" ? "property" : "string";
        break;
      case "name":
        kind = next?.text === "(" && !(t.text === "not") ? "function" : KEYWORDS.has(t.text) ? "keyword" : "name";
        break;
      case "op":
        kind = "operator";
        break;
      case "punct":
        kind = "punctuation";
        break;
      default:
        kind = "error";
    }
    return { kind, start: t.start, end: t.end };
  });
}
