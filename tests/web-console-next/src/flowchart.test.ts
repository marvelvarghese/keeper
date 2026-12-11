import {
  FLOWCHART_MARKER,
  MAX_FLOW_STEPS,
  addLink,
  addStepAfter,
  escapeFlowLabel,
  flowchartFits,
  flowchartBlockText,
  flowchartFromBlockText,
  flowchartToMermaid,
  normalizeFlowchart,
  removeStep,
  starterFlowchart,
  type FlowchartModel,
} from "@/lib/flowchart";
import { diagramSource, isDiagramHeader, mermaidFromPaste, stripDiagramConfig } from "@/lib/mermaid";

const model = (): FlowchartModel => ({
  direction: "TD",
  steps: [
    { id: "a", label: "Start", shape: "terminal" },
    { id: "b", label: "Ready?", shape: "decision" },
    { id: "c", label: "Ship it", shape: "process" },
    { id: "d", label: "Read input", shape: "io" },
  ],
  links: [
    { id: "l1", from: "a", to: "b", label: "" },
    { id: "l2", from: "b", to: "c", label: "Yes" },
    { id: "l3", from: "b", to: "d", label: "No" },
  ],
});

describe("lib/mermaid paste detection", () => {
  it("takes a lone mermaid fence, with ``` or ~~~", () => {
    expect(mermaidFromPaste("```mermaid\ngraph TD\n  A-->B\n```")).toBe("graph TD\n  A-->B");
    expect(mermaidFromPaste("\n\n~~~ mermaid\nsequenceDiagram\n  A->>B: hi\n~~~\n")).toBe(
      "sequenceDiagram\n  A->>B: hi",
    );
    expect(mermaidFromPaste("```mermaid\n\n```")).toBeNull();
  });

  it("takes raw Mermaid that starts with a diagram header", () => {
    const flow = "flowchart LR\n  A[Idea] --> B{Ready?}\n  B -- Yes --> C";
    expect(mermaidFromPaste(flow)).toBe(flow);
    expect(mermaidFromPaste("\r\n" + "sequenceDiagram\r\n  Alice->>Bob: Hi\r\n")).toBe(
      "sequenceDiagram\n  Alice->>Bob: Hi",
    );
    expect(mermaidFromPaste("%% a note\nerDiagram\n  A ||--o{ B : has")).toBe("%% a note\nerDiagram\n  A ||--o{ B : has");
    expect(mermaidFromPaste("---\ntitle: Flow\n---\nflowchart TD\n  A-->B")).not.toBeNull();
    expect(mermaidFromPaste("pie title Pets\n  \"Dogs\" : 3")).not.toBeNull();
    expect(mermaidFromPaste("gantt\n  title Plan\n  section A\n  Task :a1, 2024-01-01, 3d")).not.toBeNull();
  });

  it("leaves prose, code, links and lone headers alone", () => {
    expect(mermaidFromPaste("Graph theory is fun.\nAnd so are pies.")).toBeNull();
    expect(mermaidFromPaste("pie is my favourite dessert\nreally")).toBeNull();
    expect(mermaidFromPaste("graph of sales\n  up and to the right")).toBeNull();
    expect(mermaidFromPaste("flowchart LR")).toBeNull();
    // A heading above prose is not a diagram, whatever its case.
    expect(mermaidFromPaste("Graph\nThe graph below shows revenue.")).toBeNull();
    expect(mermaidFromPaste("Flowchart\nFirst, gather inputs.")).toBeNull();
    expect(mermaidFromPaste("Flowchart LR\nfoo --> bar")).toBeNull();
    expect(mermaidFromPaste("timeline\nthings I did this week")).toBeNull();
    expect(mermaidFromPaste("https://example.com")).toBeNull();
    expect(mermaidFromPaste("```js\nconst a = 1;\n```")).toBeNull();
    expect(mermaidFromPaste("```mermaid\ngraph TD\nA-->B\n```\nand some more text")).toBeNull();
    expect(mermaidFromPaste("")).toBeNull();
    expect(mermaidFromPaste(null)).toBeNull();
  });

  it("knows Mermaid's headers and not look-alikes", () => {
    for (const h of ["flowchart", "flowchart TD", "graph LR", "classDiagram", "stateDiagram-v2", "gitGraph", "mindmap", "C4Context", "xychart-beta"]) {
      expect(isDiagramHeader(h)).toBe(true);
    }
    for (const h of ["flowcharts", "graph paper", "journey home", "Timeline:", "pie chart"]) {
      expect(isDiagramHeader(h)).toBe(false);
    }
  });
});

describe("lib/flowchart", () => {
  it("writes Mermaid with one node per step, in the shape asked for", () => {
    expect(flowchartToMermaid(model())).toBe(
      [
        "flowchart TD",
        '  n1(["Start"])',
        '  n2{"Ready?"}',
        '  n3["Ship it"]',
        '  n4[/"Read input"/]',
        "  n1 --> n2",
        '  n2 -->|"Yes"| n3',
        '  n2 -->|"No"| n4',
      ].join("\n"),
    );
    expect(flowchartToMermaid({ ...model(), direction: "LR" }).split("\n")[0]).toBe("flowchart LR");
  });

  it("escapes labels so they can't break out, comment out or configure the diagram", () => {
    expect(escapeFlowLabel('say "hi"')).toBe("say #34;hi#34;");
    expect(escapeFlowLabel("100% %%{init: {}}%%")).not.toMatch(/[%{}"]/);
    expect(escapeFlowLabel("a]\n--> b[x")).toBe("a#93; --#62; b#91;x");
    expect(escapeFlowLabel("<img src=x onerror=alert(1)>")).not.toMatch(/[<>()]/);
    expect(escapeFlowLabel("x".repeat(500)).length).toBeLessThanOrEqual(120);
    const hostile: FlowchartModel = {
      direction: "TD",
      steps: [{ id: "a", label: '"]\n  click a call alert(1)\n%%{init:{"themeCSS":"x"}}%%', shape: "process" }],
      links: [],
    };
    const out = flowchartToMermaid(hostile);
    expect(out.split("\n")).toHaveLength(2);
    expect(stripDiagramConfig(out)).toBe(out);
    // Only the node's own closing quote-bracket: the label could not end it early.
    expect(out.match(/"\]/g)).toHaveLength(1);
    expect(out.endsWith('"]')).toBe(true);
  });

  it("names a blank step Untitled and drops links to missing steps", () => {
    const m: FlowchartModel = {
      direction: "TD",
      steps: [{ id: "a", label: "  ", shape: "process" }],
      links: [{ id: "l", from: "a", to: "gone", label: "" }],
    };
    expect(flowchartToMermaid(m)).toBe('flowchart TD\n  n1["Untitled"]');
  });

  it("round-trips through the block text, which still draws", () => {
    const text = flowchartBlockText(model());
    expect(text.startsWith(FLOWCHART_MARKER)).toBe(true);
    expect(text.split("\n")[0]).not.toContain("%%{");
    const back = flowchartFromBlockText(text);
    expect(back).toEqual(normalizeFlowchart(model()));
    expect(diagramSource(text).kind).toBe("ok");
    // A % in a label can't open a directive inside the comment.
    const pct = flowchartBlockText({ ...model(), steps: [{ id: "a", label: "%%{x}%% 50%", shape: "process" }], links: [] });
    expect(pct.split("\n")[0]).not.toContain("%%{");
    expect(flowchartFromBlockText(pct)?.steps[0]?.label).toBe("%%{x}%% 50%");
  });

  it("ignores text that isn't a builder flowchart, or a broken model", () => {
    expect(flowchartFromBlockText("flowchart TD\n  A-->B")).toBeNull();
    expect(flowchartFromBlockText(`${FLOWCHART_MARKER}{not json\nflowchart TD`)).toBeNull();
    expect(flowchartFromBlockText(`${FLOWCHART_MARKER}{"steps":[]}\nflowchart TD`)).toBeNull();
    expect(flowchartFromBlockText(null)).toBeNull();
    // Mermaid edited by hand under the marker: the builder would lose it.
    const text = flowchartBlockText(model());
    expect(flowchartFromBlockText(text)).not.toBeNull();
    expect(flowchartFromBlockText(`${text}\n  n4 --> n1`)).toBeNull();
    expect(flowchartFromBlockText(text.replace("Ship it", "Ship"))).toBeNull();
    expect(flowchartFromBlockText(`${text}\n\n`)).not.toBeNull();
  });

  it("normalizes untrusted models: shapes, duplicates, dangling links, limits", () => {
    const m = normalizeFlowchart({
      direction: "sideways",
      steps: [
        { id: "a", label: 5, shape: "hexagon" },
        { id: "a", label: "dup", shape: "process" },
        { id: "b", label: "ok", shape: "io", extra: true },
        { label: "no id" },
      ],
      links: [
        { id: "l", from: "a", to: "b", label: "x" },
        { id: "m", from: "a", to: "zzz", label: "" },
        { id: "l", from: "b", to: "a", label: "dup id" },
      ],
    });
    expect(m.direction).toBe("TD");
    expect(m.steps).toEqual([
      { id: "a", label: "", shape: "process" },
      { id: "b", label: "ok", shape: "io" },
    ]);
    expect(m.links).toHaveLength(2);
    expect(m.links[0]).toEqual({ id: "l", from: "a", to: "b", label: "x" });
    expect(m.links[1]).toMatchObject({ from: "b", to: "a", label: "dup id" });
    expect(m.links[1]!.id).not.toBe("l");
    const many = normalizeFlowchart({ steps: Array.from({ length: 200 }, (_, i) => ({ id: `s${i}` })) });
    expect(many.steps).toHaveLength(MAX_FLOW_STEPS);
  });

  it("splices a new step into the chain, removes a step with its links", () => {
    const m = model();
    const added = addStepAfter(m, "a");
    expect(added.steps).toHaveLength(5);
    const newStep = added.steps[1]!;
    expect(added.links.at(-1)).toMatchObject({ from: "a", to: newStep.id });
    // a -> b became a -> new -> b; b's own links are untouched.
    expect(added.links.find((l) => l.id === "l1")).toMatchObject({ from: newStep.id, to: "b" });
    expect(added.links.filter((l) => l.from === "b")).toHaveLength(2);
    const appended = addStepAfter(m);
    expect(appended.links.at(-1)).toMatchObject({ from: "d" });
    const removed = removeStep(m, "b");
    expect(removed.steps.map((s) => s.id)).toEqual(["a", "c", "d"]);
    expect(removed.links).toEqual([]);
    expect(addLink(m).links).toHaveLength(4);
    const one: FlowchartModel = { direction: "TD", steps: [{ id: "a", label: "", shape: "process" }], links: [] };
    expect(addLink(one).links).toHaveLength(0);
  });

  it("counts only drawn lines toward the size limit, and knows when a model won't fit", () => {
    const big = normalizeFlowchart({
      steps: Array.from({ length: 60 }, (_, i) => ({ id: `s${i}`, label: "a label of ten", shape: "process" })),
      links: Array.from({ length: 59 }, (_, i) => ({ id: `l${i}`, from: `s${i}`, to: `s${i + 1}`, label: "" })),
    });
    expect(flowchartFits(big)).toBe(true);
    expect(diagramSource(flowchartBlockText(big)).kind).toBe("ok");
    const huge = normalizeFlowchart({
      steps: Array.from({ length: 60 }, (_, i) => ({ id: `s${i}`, label: "x".repeat(120), shape: "process" })),
      links: Array.from({ length: 120 }, (_, i) => ({ id: `l${i}`, from: `s${i % 60}`, to: `s${(i + 1) % 60}`, label: "y".repeat(120) })),
    });
    expect(flowchartFits(huge)).toBe(false);
    expect(diagramSource("%% " + "c".repeat(20_000) + "\nflowchart TD\n  A-->B").kind).toBe("ok");
    expect(diagramSource("%% " + "c".repeat(50_000) + "\nflowchart TD").kind).toBe("too-large");
  });

  it("starts with a joined-up start, step and end", () => {
    const s = starterFlowchart();
    expect(s.steps.map((x) => x.shape)).toEqual(["terminal", "process", "terminal"]);
    expect(s.links).toHaveLength(2);
    expect(diagramSource(flowchartBlockText(s)).kind).toBe("ok");
  });
});
