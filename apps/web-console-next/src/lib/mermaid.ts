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

const MERMAID_ALIASES = new Set([MERMAID_LANGUAGE, "mmd"]);

/** True for a code block language that holds a Mermaid diagram. */
export function isMermaidLanguage(language: unknown): boolean {
  return typeof language === "string" && MERMAID_ALIASES.has(language.trim().toLowerCase());
}

/** Longest diagram source the app will try to draw. */
export const MAX_DIAGRAM_SOURCE = 20_000;

export type DiagramSource =
  | { kind: "empty" }
  | { kind: "too-large"; length: number }
  | { kind: "ok"; text: string };

/** What to draw for a code block's text. */
export function diagramSource(text: string | null | undefined): DiagramSource {
  const trimmed = (text ?? "").trim();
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
