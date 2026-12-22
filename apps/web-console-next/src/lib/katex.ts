import katex from "katex";

// Equations (KB-3): LaTeX rendered with KaTeX. The source is a block's prop,
// which any member or agent who can edit the page can set, so it is input:
// KaTeX runs with `trust: false` (no \href, \url, \htmlData, \includegraphics
// and the like), with size and macro-expansion limits so a hostile string
// can neither draw a huge box nor loop, and never throws into the editor.

/** The longest source rendered; past it the equation shows a quiet line instead. */
export const MAX_EQUATION_SOURCE = 4000;

/**
 * The most HTML one equation may make. `maxExpand` bounds how many times
 * macros expand, not what they output, and a matrix with a thousand columns
 * needs no macro at all: past this the markup is not put in the page.
 */
export const MAX_EQUATION_HTML = 200_000;

/**
 * Macro definitions are refused (KB-3 review): a few kilobytes of \def can
 * expand to megabytes of HTML, or take KaTeX tens of seconds, in every
 * viewer's tab. Equations use KaTeX's built-in commands only.
 */
const MACRO_DEFINITION_RE = /\\(?:def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|providecommand|DeclareMathOperator|global)(?![a-zA-Z])/;

/** KaTeX's options, fresh per call: `macros` is mutated by \gdef, so it is never shared. */
export function katexOptions(displayMode: boolean): katex.KatexOptions {
  return {
    displayMode,
    throwOnError: false,
    trust: false,
    strict: "ignore",
    maxSize: 20,
    maxExpand: 100,
    output: "htmlAndMathml",
    macros: {},
  };
}

export type EquationRender = { ok: true; html: string } | { ok: false; message: string };

/**
 * The HTML KaTeX makes for `latex`, or why there is none. Safe to put in the
 * page: KaTeX escapes the source and, untrusted, emits no links or raw HTML.
 */
export function renderEquation(latex: string, displayMode: boolean): EquationRender {
  const source = latex.trim();
  if (source.length === 0) return { ok: false, message: "Empty equation" };
  if (source.length > MAX_EQUATION_SOURCE) return { ok: false, message: "This equation is too long to show" };
  if (MACRO_DEFINITION_RE.test(source)) return { ok: false, message: "Equations cannot define macros" };
  try {
    const html = katex.renderToString(source, katexOptions(displayMode));
    if (html.length > MAX_EQUATION_HTML) return { ok: false, message: "This equation is too large to show" };
    return { ok: true, html };
  } catch (err) {
    // throwOnError: false covers parse errors; anything else is shown, not thrown.
    return { ok: false, message: err instanceof Error ? err.message : "This equation could not be shown" };
  }
}

/**
 * The text of an inline `$…$` just typed, if the last character completes
 * one: an opening `$` not preceded by `$`, a backslash or a word character,
 * content that neither starts nor ends with a space ("$5 and $10" is not
 * one), and no `$`, line break or inline node inside.
 */
export function inlineEquationBeforeCaret(textBefore: string): { latex: string; length: number } | null {
  // U+FFFC stands for an inline node (a mention, a page link): never swallowed.
  const m = /(^|[^\\$\w])\$([^\s$\ufffc](?:[^$\ufffc\n]*[^\s$\\\ufffc])?)\$$/.exec(textBefore);
  if (!m) return null;
  const latex = m[2]!;
  return { latex, length: latex.length + 2 };
}

/** An inline equation is one line: line breaks become spaces, and the ends are trimmed. */
export function inlineLatex(latex: string): string {
  return latex.replace(/\s*[\r\n]+\s*/g, " ").trim();
}
