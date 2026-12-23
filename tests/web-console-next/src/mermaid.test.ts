import {
  DIAGRAM_NOT_LOADED,
  DIAGRAM_WAIT_MS,
  MAX_DIAGRAM_SOURCE,
  MERMAID_LANGUAGE,
  MERMAID_STARTER,
  describeDiagramError,
  diagramFrameDocument,
  diagramSource,
  hasOutsidePicture,
  isLocalAddress,
  isMermaidLanguage,
  isUnsafeDiagramCss,
  mermaidConfig,
  mermaidThemeFor,
  nextDiagramId,
  sanitizeDiagramCss,
  stripDiagramConfig,
  whenSlow,
  within,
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

  it("reads a diagram without its config", () => {
    const init = '{init: {"themeCSS":".a{}"}}%%';
    expect(stripDiagramConfig(`%%%%{a}%%${init}\nflowchart TD`).trim()).toBe("flowchart TD");
    const front = "---\nconfig: {}\n---\n";
    expect(stripDiagramConfig(`${front}${front}flowchart TD`)).toBe("flowchart TD");
    expect(stripDiagramConfig(`${front}flowchart TD`.replace(/\n/g, "\r"))).toBe("flowchart TD");
    expect(stripDiagramConfig("flowchart TD\r\n A-->B")).toBe("flowchart TD\n A-->B");
  });

  it("keeps what Keeper sets", () => {
    const { secure } = mermaidConfig(false);
    for (const key of ["secure", "securityLevel", "maxTextSize", "themeCSS", "themeVariables", "fontFamily", "dompurifyConfig"]) expect(secure).toContain(key);
  });

  it("draws in a page that loads the app's own files only", () => {
    const html = diagramFrameDocument({
      origin: "https://app.example",
      script: 'https://app.example/_next/static/media/mermaid.js?a=1&b="2"',
      styles: [{ href: "https://app.example/_next/static/css/a.css" }, { css: ".a{}</style><b>" }],
    });
    const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)![1]!;
    expect(policy.split("; ")).toEqual([
      "default-src 'none'", "script-src https://app.example", "style-src https://app.example 'unsafe-inline'", "font-src https://app.example data:", "img-src data:", "base-uri 'none'", "form-action 'none'",
    ]);
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<link"));
    expect(html).toContain('<script src="https://app.example/_next/static/media/mermaid.js?a=1&amp;b=&quot;2&quot;"></script>');
    expect(html).not.toContain("</style><b>");
  });

  it("tells a reader when a drawing is slow, and gives it up when it never comes", async () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let told = 0;
    whenSlow(20, wait(80), () => (told += 1));
    whenSlow(20, Promise.resolve(), () => (told += 10));
    whenSlow(20, Promise.reject(new Error("x")), () => (told += 100));
    await wait(60);
    expect(told).toBe(1);
    await expect(within(20, DIAGRAM_NOT_LOADED, new Promise(() => undefined))).rejects.toThrow(DIAGRAM_NOT_LOADED);
    await expect(within(50, "late", Promise.resolve("svg"))).resolves.toBe("svg");
    await expect(within(50, "late", Promise.reject(new Error("why")))).rejects.toThrow("why");
    expect(DIAGRAM_WAIT_MS).toBeLessThanOrEqual(5_000);
    expect(describeDiagramError(new Error(DIAGRAM_NOT_LOADED))).toBe("Couldn't draw this diagram: the drawing didn't load. Its text is above.");
  });

  it("reads CSS as the browser does", () => {
    for (const css of ["mask:u\\72l(https://site.example/a)", "mask:\\55 RL(//site.example/a", "@\\69mport 'x';", "background:src('x')", "background:cross-fade(x, y)", 'background:url("https://site.example/a")', "mask:url(data:text/html,x)", "mask:\\5c 75rl(https://site.example/a),fill:url(//site.example/b)", "mask:\\5c\\5c 75rl(//site.example/a);fill:u\\72l(x)"]) {
      expect([css, isUnsafeDiagramCss(css)]).toEqual([css, true]);
      const clean = sanitizeDiagramCss(css);
      expect([clean, isUnsafeDiagramCss(clean), clean.includes("\\")]).toEqual([clean, false, false]);
    }
    for (const css of ["fill:url(#a)", 'marker-end:url("#a")', "background:url(data:image/png;base64,AA)", "content:'\\201C'", "transform:translate(1px,2px)", "--my-image:x"]) expect([css, isUnsafeDiagramCss(css)]).toEqual([css, false]);
  });

  it("knows a picture written out in the diagram from one kept elsewhere", () => {
    for (const address of ["", "#arrow", " #a ", "data:image/png;base64,AAAA", "data:image/svg+xml,<svg/>"]) expect(isLocalAddress(address)).toBe(true);
    for (const address of ["https://site.example/a.png", "//site.example/a.png", "/a.png", "a.png", "data:text/html,x"]) expect(isLocalAddress(address)).toBe(false);
    const db = (...imgs: unknown[]) => ({ getVertices: () => new Map(imgs.map((img, i) => [`n${i}`, { id: `n${i}`, img }])) });
    expect(hasOutsidePicture(db(undefined, "data:image/png;base64,AAAA"))).toBe(false);
    expect(hasOutsidePicture(db(undefined, "https://site.example/a.png"))).toBe(true);
    expect(hasOutsidePicture(db(["https://site.example/a.png"]))).toBe(true);
    for (const other of [null, undefined, {}, { getVertices: () => ({}) }]) expect(hasOutsidePicture(other)).toBe(false);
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
