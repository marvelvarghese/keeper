"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";

type DemoState = "idle" | "pasting" | "drawn";

/**
 * The landing page's one moment of motion: a mermaid block is pasted and the
 * diagram draws itself, as it does in the editor. It plays once, when it
 * comes into view. The server renders the finished diagram, so it is there
 * without JavaScript and for anyone who prefers reduced motion.
 */
export function PasteDemo() {
  const ref = React.useRef<HTMLDivElement>(null);
  const [state, setState] = React.useState<DemoState>("drawn");

  React.useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!("IntersectionObserver" in window)) return;
    const rect = el.getBoundingClientRect();
    // Already on screen when the page loaded: leave it drawn, no flash.
    if (rect.top < window.innerHeight && rect.bottom > 0) return;
    setState("idle");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        timer = setTimeout(() => setState("pasting"), 700);
      },
      { threshold: 0.55 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, []);

  const replay = () => {
    setState("idle");
    requestAnimationFrame(() => requestAnimationFrame(() => setState("pasting")));
  };

  return (
    <div ref={ref} className="mz-demo" data-state={state}>
      <pre className="mz-demo-code" aria-label="Mermaid source">
        <span className="f">```mermaid</span>
        {"\n"}
        <span className="k">flowchart</span> LR{"\n"}
        {"  "}A([Idea]) --&gt; B{"{"}Ready?{"}"}
        {"\n"}
        {"  "}B -- Yes --&gt; C[Ship it]{"\n"}
        {"  "}B -- No --&gt; D[Revise]{"\n"}
        {"  "}D --&gt; A{"\n"}
        <span className="f">```</span>
      </pre>
      <div className="mz-demo-stage">
        <div className="mz-demo-hint">Paste a mermaid block onto any page</div>
        <svg viewBox="0 0 560 236" role="img" aria-label="Flowchart: Idea, then Ready?; yes leads to Ship it, no leads to Revise and back to Idea">
          <g className="node" style={{ "--i": 0 } as React.CSSProperties}>
            <rect x="10" y="60" width="110" height="48" rx="24" />
            <text x="65" y="89" textAnchor="middle">Idea</text>
          </g>
          <g className="node decision" style={{ "--i": 1 } as React.CSSProperties}>
            <path d="M240 38 L304 84 L240 130 L176 84 Z" />
            <text x="240" y="89" textAnchor="middle">Ready?</text>
          </g>
          <g className="node" style={{ "--i": 2 } as React.CSSProperties}>
            <rect x="420" y="60" width="130" height="48" rx="10" />
            <text x="485" y="89" textAnchor="middle">Ship it</text>
          </g>
          <g className="node" style={{ "--i": 3 } as React.CSSProperties}>
            <rect x="180" y="180" width="120" height="44" rx="10" />
            <text x="240" y="207" textAnchor="middle">Revise</text>
          </g>

          <path className="edge" d="M120 84 L168 84" style={{ "--i": 0, "--len": 48 } as React.CSSProperties} />
          <path className="arrow" d="M168 79 L176 84 L168 89 Z" style={{ "--i": 0 } as React.CSSProperties} />

          <path className="edge" d="M304 84 L412 84" style={{ "--i": 1, "--len": 108 } as React.CSSProperties} />
          <path className="arrow" d="M412 79 L420 84 L412 89 Z" style={{ "--i": 1 } as React.CSSProperties} />
          <text className="edge-label" x="358" y="74" textAnchor="middle" style={{ "--i": 1 } as React.CSSProperties}>
            Yes
          </text>

          <path className="edge" d="M240 130 L240 172" style={{ "--i": 2, "--len": 42 } as React.CSSProperties} />
          <path className="arrow" d="M235 172 L240 180 L245 172 Z" style={{ "--i": 2 } as React.CSSProperties} />
          <text className="edge-label" x="252" y="158" style={{ "--i": 2 } as React.CSSProperties}>
            No
          </text>

          <path className="edge" d="M180 202 L65 202 L65 116" style={{ "--i": 3, "--len": 201 } as React.CSSProperties} />
          <path className="arrow" d="M60 116 L65 108 L70 116 Z" style={{ "--i": 3 } as React.CSSProperties} />
        </svg>
      </div>
      {state === "drawn" ? null : (
        <span className="sr-only" aria-live="polite">
          {state === "pasting" ? "Diagram drawn from the pasted block" : ""}
        </span>
      )}
      <div className="mz-demo-foot">
        <button type="button" className="mz-demo-replay" onClick={replay}>
          <RotateCcw size={14} aria-hidden />
          Paste again
        </button>
      </div>
    </div>
  );
}
