/**
 * Mermaid diagrams, the logic half (no DOM, no mermaid import): which code
 * blocks are diagrams, what text to draw, which theme, and how a failure
 * reads. The editor half is `components/editor/mermaid-preview.ts`.
 *
 * A diagram is not its own block type. It is a `codeBlock` whose language is
 * `mermaid`, so pages-worker's projection, the Markdown converter and the MCP
 * tools already store and round-trip it as a ```mermaid fence; only the app
 * draws it.
 */

/** The code block language that marks a diagram. */
export const MERMAID_LANGUAGE = "mermaid";

/**
 * True for a code block language that holds a Mermaid diagram. BlockNote
 * stores the language select's key, so only `mermaid` itself reaches here.
 */
export function isMermaidLanguage(language: unknown): boolean {
  return typeof language === "string" && language.trim().toLowerCase() === MERMAID_LANGUAGE;
}

/**
 * Longest diagram source the app will try to draw. Mermaid lays out on the
 * main thread, and every viewer of the page draws it, so keep this modest.
 */
export const MAX_DIAGRAM_SOURCE = 10_000;

/**
 * Removes the parts of a diagram that configure Mermaid rather than describe
 * the diagram: `%%{init: …}%%` directives and a leading `---` front-matter
 * block. Mermaid keeps `securityLevel` out of their reach, but not
 * `themeCSS`, `fontFamily` or `themeVariables`, which land in a <style> in
 * the SVG; a member or an agent could use them to make every viewer fetch a
 * URL. Keeper sets the theme itself.
 */
export function stripDiagramConfig(text: string): string {
  let out = text.replace(/^\uFEFF/, "");
  const frontMatter = /^\s*---[ \t]*\r?\n[\s\S]*?\r?\n[ \t]*---[ \t]*(?:\r?\n|$)/;
  out = out.replace(frontMatter, "");
  out = out.replace(/%%\{[\s\S]*?\}%%/g, "");
  return out;
}

// `url(…)` that is not a same-document `#fragment` (Mermaid's own CSS points
// at its markers, gradients and shadows that way).
const EXTERNAL_URL = /url\s*\((?![\s'"]*#)[^)]*\)/gi;
const IMPORT_RULE = /@import[^;]*;?/gi;
const RISKY_FUNCTION = /(?:-webkit-)?(?:image-set|expression)\s*\(/gi;

/** True when diagram CSS could reach the network. */
export function isUnsafeDiagramCss(css: string): boolean {
  const probe = (re: RegExp) => {
    re.lastIndex = 0;
    return re.test(css);
  };
  return probe(EXTERNAL_URL) || probe(IMPORT_RULE) || probe(RISKY_FUNCTION);
}

/**
 * Diagram CSS with every way out to the network neutralised: external
 * `url()` becomes `none`, `@import` goes, and `image-set()`/`expression()`
 * become an invalid function the browser ignores. `url(#…)` stays.
 */
export function sanitizeDiagramCss(css: string): string {
  return css
    .replace(IMPORT_RULE, "")
    .replace(EXTERNAL_URL, "none")
    .replace(RISKY_FUNCTION, "keeper-blocked(");
}

export type DiagramSource =
  | { kind: "empty" }
  | { kind: "too-large"; length: number }
  | { kind: "ok"; text: string };

/** What to draw for a code block's text. */
export function diagramSource(text: string | null | undefined): DiagramSource {
  const trimmed = stripDiagramConfig(text ?? "").trim();
  if (trimmed.length === 0) return { kind: "empty" };
  if (trimmed.length > MAX_DIAGRAM_SOURCE) return { kind: "too-large", length: trimmed.length };
  return { kind: "ok", text: trimmed };
}

/** Mermaid's theme for the app's colour scheme. */
export function mermaidThemeFor(dark: boolean): "dark" | "default" {
  return dark ? "dark" : "default";
}

/**
 * The options every render uses. `strict` makes Mermaid sanitize labels and
 * drop click handlers and scripts, which matters because a page's text may
 * come from another member, an import or an agent.
 */
export function mermaidConfig(dark: boolean) {
  return {
    startOnLoad: false,
    securityLevel: "strict" as const,
    theme: mermaidThemeFor(dark),
    fontFamily: "inherit",
    // A failed draw otherwise leaves Mermaid's error graphic in <body>.
    suppressErrorRendering: true,
  };
}

/** One quiet line for a diagram that does not parse. */
export function describeDiagramError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof (err as { message?: unknown } | null)?.message === "string"
          ? String((err as { message: string }).message)
          : "";
  const firstLine =
    raw
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  if (!firstLine) return "Couldn't draw this diagram.";
  const clipped = firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine;
  return `Couldn't draw this diagram: ${clipped}`;
}

let diagramCounter = 0;

/** A fresh element id for one Mermaid render (Mermaid needs a unique id). */
export function nextDiagramId(): string {
  diagramCounter += 1;
  return `keeper-mermaid-${diagramCounter}`;
}

/** What "Diagram" in the slash menu starts with. */
export const MERMAID_STARTER = [
  "flowchart LR",
  "  A[Idea] --> B{Ready?}",
  "  B -- Yes --> C[Ship it]",
  "  B -- Not yet --> A",
].join("\n");
