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
  // `%%` comment lines (such as a builder flowchart's model) never reach
  // Mermaid's layout, so only the drawing lines count toward the limit; the
  // whole text still has a hard ceiling.
  const drawn = trimmed
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("%%"))
    .join("\n");
  if (drawn.length > MAX_DIAGRAM_SOURCE || trimmed.length > MAX_DIAGRAM_SOURCE * 4) {
    return { kind: "too-large", length: trimmed.length };
  }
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

/**
 * The first line of every Mermaid diagram type, as a pattern for that line
 * alone. Words that are also ordinary English ("graph", "pie", "journey",
 * "timeline") must stand on their own or carry Mermaid's own syntax, so a
 * pasted sentence is never mistaken for a diagram.
 */
const DIAGRAM_HEADERS: readonly RegExp[] = [
  /^flowchart(?:-elk)?(?:\s+(?:TB|TD|BT|RL|LR))?$/,
  /^graph\s+(?:TB|TD|BT|RL|LR)$/,
  /^graph$/,
  /^sequenceDiagram$/,
  /^classDiagram(?:-v2)?$/,
  /^stateDiagram(?:-v2)?$/,
  /^erDiagram$/,
  /^journey$/,
  /^gantt$/,
  /^pie(?:\s+showData)?(?:\s+title\s+.+)?$/,
  /^gitGraph(?:\s*:?\s*(?:LR|TB|BT)\s*:?)?$/,
  /^mindmap$/,
  /^timeline$/,
  /^quadrantChart$/,
  /^requirementDiagram$/,
  /^C4(?:Context|Container|Component|Dynamic|Deployment)$/,
  /^sankey(?:-beta)?$/,
  /^xychart(?:-beta)?(?:\s+horizontal)?$/,
  /^block(?:-beta)?$/,
  /^packet(?:-beta)?$/,
  /^kanban$/,
  /^architecture(?:-beta)?$/,
  /^radar(?:-beta)?$/,
  /^treemap(?:-beta)?$/,
];

/** Arrows, links and the brackets, colons and pipes Mermaid bodies use. */
const DIAGRAM_SYNTAX = /-->|---|->>|-->>|-\)|==>|-\.-|<<|[:[\](){}|]/;

/** True when a line is the header line of a Mermaid diagram (case matters, as in Mermaid). */
export function isDiagramHeader(line: string): boolean {
  const trimmed = line.trim();
  return DIAGRAM_HEADERS.some((re) => re.test(trimmed));
}

/**
 * The Mermaid source in pasted text, or null when the paste is not a diagram.
 * A diagram is either one ```mermaid fence (with nothing else around it but
 * blank lines) or text whose first line that is not blank, a `%%` comment or
 * front matter is a diagram header, followed by at least one more line.
 */
export function mermaidFromPaste(text: string | null | undefined): string | null {
  const raw = (text ?? "").replace(/\r\n?/g, "\n");
  if (raw.trim().length === 0 || raw.length > MAX_DIAGRAM_SOURCE) return null;

  const fence = /^\s*(`{3,}|~{3,})[ \t]*(?:mermaid|mmd)[ \t]*\n([\s\S]*?)\n[ \t]*\1[ \t]*\s*$/i.exec(raw);
  if (fence) {
    const body = fence[2] ?? "";
    return body.trim().length > 0 ? body.replace(/\s+$/, "") : null;
  }

  const lines = stripDiagramConfig(raw).split("\n");
  const meaningful = lines.filter((line) => {
    const t = line.trim();
    return t.length > 0 && !t.startsWith("%%");
  });
  if (meaningful.length < 2) return null;
  if (!isDiagramHeader(meaningful[0]!)) return null;
  // A heading such as "graph" followed by prose is not a diagram: some line
  // after the header must use Mermaid's own syntax.
  if (!meaningful.slice(1).some((line) => DIAGRAM_SYNTAX.test(line))) return null;
  return raw.trim();
}
