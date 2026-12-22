import katex from "katex";

// Equations (KB-3): LaTeX rendered with KaTeX. The source is a block's prop,
// which any member or agent who can edit the page can set, so it is input:
// KaTeX runs with `trust: false` (no \href, \url, \htmlData, \includegraphics
// and the like), with size and macro-expansion limits so a hostile string
// can neither draw a huge box nor loop, and never throws into the editor.

/** The longest source rendered; past it the equation shows a quiet line instead. */
export const MAX_EQUATION_SOURCE = 4000;

/** KaTeX's options, fresh per call: `macros` is mutated by \gdef, so it is never shared. */
export function katexOptions(displayMode: boolean): katex.KatexOptions {
  return {
    displayMode,
    throwOnError: false,
    trust: false,
    strict: "ignore",
    maxSize: 20,
    maxExpand: 500,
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
  try {
    return { ok: true, html: katex.renderToString(source, katexOptions(displayMode)) };
  } catch (err) {
    // throwOnError: false covers parse errors; anything else is shown, not thrown.
    return { ok: false, message: err instanceof Error ? err.message : "This equation could not be shown" };
  }
}

/**
 * The text of an inline `$…$` just typed, if the last character completes
 * one: an opening `$` not preceded by `$`, a backslash or a word character,
 * content that neither starts nor ends with a space ("$5 and $10" is not
 * one), and no `$` inside.
 */
export function inlineEquationBeforeCaret(textBefore: string): { latex: string; length: number } | null {
  const m = /(^|[^\\$\w])\$([^\s$](?:[^$]*[^\s$\\])?)\$$/.exec(textBefore);
  if (!m) return null;
  const latex = m[2]!;
  return { latex, length: latex.length + 2 };
}
