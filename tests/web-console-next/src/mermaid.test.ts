import {
  MAX_DIAGRAM_SOURCE,
  MERMAID_LANGUAGE,
  MERMAID_STARTER,
  describeDiagramError,
  diagramSource,
  isMermaidLanguage,
  isUnsafeDiagramCss,
  mermaidConfig,
  mermaidThemeFor,
  nextDiagramId,
  sanitizeDiagramCss,
  stripDiagramConfig,
} from "@/lib/mermaid";

describe("lib/mermaid", () => {
  it("treats the mermaid language as a diagram, case and spaces aside", () => {
    expect(isMermaidLanguage(MERMAID_LANGUAGE)).toBe(true);
    expect(isMermaidLanguage(" Mermaid ")).toBe(true);
    expect(isMermaidLanguage("mmd")).toBe(false);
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

  it("strips init directives and front-matter config before drawing", () => {
    const hostile =
      '%%{init: {"themeCSS": ".node rect{fill:url(https://evil.example/t)}"}}%%\nflowchart LR\n  A-->B';
    expect(stripDiagramConfig(hostile).trim()).toBe("flowchart LR\n  A-->B");
    const multi = "%%{\n  init: { 'theme': 'forest' }\n}%%\ngraph TD\n A-->B\n%%{wrap}%%";
    expect(stripDiagramConfig(multi)).not.toContain("%%{");
    const front = '---\nconfig:\n  themeCSS: "x{background:url(//evil)}"\n---\nflowchart LR\n  A-->B';
    expect(stripDiagramConfig(front).trim()).toBe("flowchart LR\n  A-->B");
    // A plain comment and a later horizontal rule-like line stay.
    expect(stripDiagramConfig("graph TD\n%% note\nA-->B")).toBe("graph TD\n%% note\nA-->B");
    expect(diagramSource(hostile)).toEqual({ kind: "ok", text: "flowchart LR\n  A-->B" });
    expect(diagramSource("%%{init: {}}%%")).toEqual({ kind: "empty" });
  });

  it("flags diagram CSS that could reach the network", () => {
    expect(isUnsafeDiagramCss(".a{fill:url(https://evil.example/t)}")).toBe(true);
    expect(isUnsafeDiagramCss(".a{fill:URL ( x )}")).toBe(true);
    expect(isUnsafeDiagramCss('@import "https://evil.example/x.css";')).toBe(true);
    expect(isUnsafeDiagramCss(".a{background:image-set(x 1x)}")).toBe(true);
    expect(isUnsafeDiagramCss("#d1 .node rect{fill:#ececff;stroke:#9370db}")).toBe(false);
    // Mermaid's own same-document references are fine.
    expect(isUnsafeDiagramCss("#d1 .node{filter:url(#drop-shadow)}")).toBe(false);
    expect(isUnsafeDiagramCss("#d1 .edge{marker-end:url( '#d1-arrowhead' )}")).toBe(false);
  });

  it("neutralises network CSS but keeps Mermaid's own fragment references", () => {
    const css =
      '@import "https://evil.example/x.css";#d1 .node rect{fill:url(https://evil.example/t);' +
      "filter:url(#drop-shadow)}#d1 .a{background:-webkit-image-set(x 1x)}";
    const out = sanitizeDiagramCss(css);
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("@import");
    expect(out).toContain("fill:none");
    expect(out).toContain("filter:url(#drop-shadow)");
    expect(isUnsafeDiagramCss(out)).toBe(false);
    const plain = "#d1 .node rect{fill:#ececff}";
    expect(sanitizeDiagramCss(plain)).toBe(plain);
  });

  it("always renders in strict security mode, themed for light and dark", () => {
    expect(mermaidThemeFor(true)).toBe("dark");
    expect(mermaidThemeFor(false)).toBe("default");
    for (const dark of [true, false]) {
      const cfg = mermaidConfig(dark);
      expect(cfg.securityLevel).toBe("strict");
      expect(cfg.startOnLoad).toBe(false);
      expect(cfg.suppressErrorRendering).toBe(true);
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
