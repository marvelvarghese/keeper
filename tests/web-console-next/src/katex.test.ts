import { MAX_EQUATION_HTML, MAX_EQUATION_SOURCE, inlineEquationBeforeCaret, inlineLatex, katexOptions, renderEquation } from "@/lib/katex";

function html(latex: string, display = false): string {
  const r = renderEquation(latex, display);
  if (!r.ok) throw new Error(r.message);
  return r.html;
}

describe("lib/katex (KB-3)", () => {
  it("renders LaTeX to KaTeX markup, inline or display", () => {
    expect(html("E = mc^2")).toContain('class="katex"');
    expect(html("\\frac{a}{b}", true)).toContain("katex-display");
  });

  it("runs untrusted, with limits, and never shares macros between renders", () => {
    const a = katexOptions(false);
    const b = katexOptions(true);
    expect(a).toMatchObject({ trust: false, throwOnError: false, maxSize: 20, maxExpand: 100, strict: "ignore" });
    expect(a.macros).not.toBe(b.macros);
  });

  it("renders hostile strings as inert text: no links, scripts, handlers or raw HTML", () => {
    const hostile = [
      "\\href{javascript:alert(1)}{click}",
      "\\url{javascript:alert(1)}",
      "\\htmlData{x=1}{y}",
      "\\htmlClass{evil}{y}",
      "\\htmlStyle{background:url(https://evil.test/x)}{y}",
      "\\htmlId{root}{y}",
      "\\includegraphics{https://evil.test/a.png}",
      "<img src=x onerror=alert(1)>",
      "\\text{<script>alert(1)</script>}",
      "\\def\\a{\\a\\a}\\a",
      "\\rule{100000em}{100000em}",
    ];
    for (const latex of hostile) {
      const r = renderEquation(latex, true);
      const out = r.ok ? r.html : "";
      // No element or attribute that acts; the source itself appears only
      // escaped, as the MathML annotation's text.
      const markup = out.replace(/<annotation encoding="application\/x-tex">[^<]*<\/annotation>/g, "");
      expect(markup).not.toMatch(/<a\b|<script|<img|<iframe|\son\w+=|href=|src=|data-x=|id="root"|class="evil"|javascript:|evil\.test/i);
    }
  });

  it("refuses macro definitions, which can blow up into megabytes or minutes (KB-3 review)", () => {
    const bomb = "\\def\\a{" + "x+".repeat(1800) + "}" + "\\a".repeat(30);
    const start = Date.now();
    expect(renderEquation(bomb, true)).toEqual({ ok: false, message: "Equations cannot define macros" });
    for (const def of ["\\gdef\\f{x}\\f", "\\newcommand{\\f}{x}\\f", "\\renewcommand\\f{x}", "\\let\\f=x", "\\global\\def\\f{x}"]) {
      expect(renderEquation(def, false).ok).toBe(false);
    }
    // A command that merely starts with "def" is fine.
    expect(renderEquation("\\deg x", false).ok).toBe(true);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("does not put an oversized render in the page", () => {
    const wide = "\\begin{matrix}" + "a&".repeat(1300) + "\\end{matrix}";
    const r = renderEquation(wide, true);
    expect(r.ok).toBe(false);
    expect(MAX_EQUATION_HTML).toBe(200_000);
  });

  it("keeps an inline equation to one trimmed line", () => {
    expect(inlineLatex(" x\n\n# h\n- list ")).toBe("x # h - list");
  });

  it("caps the source length and reports an empty one", () => {
    expect(renderEquation("   ", false)).toEqual({ ok: false, message: "Empty equation" });
    expect(renderEquation("x".repeat(MAX_EQUATION_SOURCE + 1), false).ok).toBe(false);
  });

  it("finds an inline $…$ just closed, but not prices or escaped dollars", () => {
    expect(inlineEquationBeforeCaret("so $x^2$")).toEqual({ latex: "x^2", length: 5 });
    expect(inlineEquationBeforeCaret("$a+b$")).toEqual({ latex: "a+b", length: 5 });
    expect(inlineEquationBeforeCaret("costs $5 and $")).toBeNull();
    expect(inlineEquationBeforeCaret("costs $ 5$")).toBeNull();
    expect(inlineEquationBeforeCaret("a \\$x$")).toBeNull();
    expect(inlineEquationBeforeCaret("US$x$")).toBeNull();
    expect(inlineEquationBeforeCaret("$$")).toBeNull();
    expect(inlineEquationBeforeCaret("x$")).toBeNull();
    // U+FFFC is an inline node (a mention): never swallowed into an equation.
    expect(inlineEquationBeforeCaret("$a \ufffc b$")).toBeNull();
  });
});
