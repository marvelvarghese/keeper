import {
  MAX_DIAGRAM_SOURCE,
  MERMAID_LANGUAGE,
  MERMAID_STARTER,
  describeDiagramError,
  diagramSource,
  isMermaidLanguage,
  mermaidConfig,
  mermaidThemeFor,
  nextDiagramId,
} from "@/lib/mermaid";

describe("lib/mermaid", () => {
  it("treats mermaid and its alias as diagrams, case and spaces aside", () => {
    expect(isMermaidLanguage(MERMAID_LANGUAGE)).toBe(true);
    expect(isMermaidLanguage("Mermaid")).toBe(true);
    expect(isMermaidLanguage(" mmd ")).toBe(true);
    expect(isMermaidLanguage("markdown")).toBe(false);
    expect(isMermaidLanguage("text")).toBe(false);
    expect(isMermaidLanguage("")).toBe(false);
    expect(isMermaidLanguage(undefined)).toBe(false);
    expect(isMermaidLanguage(42)).toBe(false);
  });

  it("draws trimmed text, and says when there is nothing or too much", () => {
    expect(diagramSource("  graph TD\n A-->B \n")).toEqual({ kind: "ok", text: "graph TD\n A-->B" });
    expect(diagramSource("   \n ")).toEqual({ kind: "empty" });
    expect(diagramSource(null)).toEqual({ kind: "empty" });
    expect(diagramSource(undefined)).toEqual({ kind: "empty" });
    const huge = "graph TD\n" + "A-->B\n".repeat(MAX_DIAGRAM_SOURCE);
    const res = diagramSource(huge);
    expect(res.kind).toBe("too-large");
  });

  it("always renders in strict security mode, themed for light and dark", () => {
    expect(mermaidThemeFor(true)).toBe("dark");
    expect(mermaidThemeFor(false)).toBe("default");
    for (const dark of [true, false]) {
      const cfg = mermaidConfig(dark);
      expect(cfg.securityLevel).toBe("strict");
      expect(cfg.startOnLoad).toBe(false);
      expect(cfg.theme).toBe(mermaidThemeFor(dark));
    }
  });

  it("turns a parse error into one short line", () => {
    expect(describeDiagramError(new Error("Parse error on line 2:\n...A-->\n---^"))).toBe(
      "Couldn't draw this diagram: Parse error on line 2:",
    );
    expect(describeDiagramError({ message: "\n\n  No diagram type detected  " })).toBe(
      "Couldn't draw this diagram: No diagram type detected",
    );
    expect(describeDiagramError("bad")).toBe("Couldn't draw this diagram: bad");
    expect(describeDiagramError(null)).toBe("Couldn't draw this diagram.");
    expect(describeDiagramError(new Error(""))).toBe("Couldn't draw this diagram.");
    const long = describeDiagramError(new Error("x".repeat(500)));
    expect(long.length).toBeLessThan(220);
    expect(long.endsWith("…")).toBe(true);
  });

  it("hands out a new element id for every render", () => {
    const a = nextDiagramId();
    const b = nextDiagramId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^keeper-mermaid-\d+$/);
  });

  it("starts the slash menu's Diagram with a flowchart", () => {
    expect(MERMAID_STARTER.split("\n")[0]).toBe("flowchart LR");
    expect(diagramSource(MERMAID_STARTER).kind).toBe("ok");
  });
});
