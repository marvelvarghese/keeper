"use client";

import * as React from "react";
import { clampPart, GAP, partLimits, usualPart } from "@/lib/beside";
import { readBesidePart, writeBesidePart } from "@/lib/local-state";

const VAR = "--beside-part";
const STEP = 0.03;

/**
 * The space between the two cards (KL-1): drag it, double-click for the usual
 * width, arrow keys. It moves on the element itself while dragged, and the
 * width is kept on this computer.
 */
export function SplitHandle({ cards }: { cards: React.RefObject<HTMLDivElement | null> }) {
  const handle = React.useRef<HTMLDivElement>(null);
  const [part, setPart] = React.useState<number | null>(null);
  const room = () => {
    const el = cards.current;
    if (!el) return 0;
    const style = getComputedStyle(el);
    return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  };
  const put = React.useCallback(
    (next: number | null) => {
      if (next === null) cards.current?.style.removeProperty(VAR);
      else cards.current?.style.setProperty(VAR, String(next));
      setPart(next);
    },
    [cards],
  );
  React.useLayoutEffect(() => put(readBesidePart()), [put]);

  const keep = (next: number | null) => {
    put(next);
    writeBesidePart(next);
  };
  const current = () => clampPart(part ?? usualPart(window.innerWidth), room());

  const held = React.useRef<{ x: number; part: number; last: number } | null>(null);
  const limits = typeof window === "undefined" ? { min: 0.2, max: 0.8 } : partLimits(room() || window.innerWidth);
  const shown = part ?? (typeof window === "undefined" ? 0.42 : usualPart(window.innerWidth));

  return (
    <div
      ref={handle}
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the second card"
      aria-valuemin={Math.round(limits.min * 100)}
      aria-valuemax={Math.round(limits.max * 100)}
      aria-valuenow={Math.round(Math.min(limits.max, Math.max(limits.min, shown)) * 100)}
      tabIndex={0}
      title="Drag to resize, double-click for the usual width"
      className="app-split"
      style={{ width: GAP }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const from = current();
        held.current = { x: e.clientX, part: from, last: from };
        document.documentElement.setAttribute("data-splitting", "");
      }}
      onPointerMove={(e) => {
        if (!held.current) return;
        const all = room();
        if (!all) return;
        held.current.last = clampPart(held.current.part + (held.current.x - e.clientX) / all, all);
        cards.current?.style.setProperty(VAR, String(held.current.last));
      }}
      onLostPointerCapture={() => {
        document.documentElement.removeAttribute("data-splitting");
        const was = held.current;
        held.current = null;
        if (was && was.last !== was.part) keep(was.last);
      }}
      onDoubleClick={() => keep(null)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          keep(clampPart(current() + (e.key === "ArrowLeft" ? STEP : -STEP), room()));
        } else if (e.key === "Home") {
          e.preventDefault();
          keep(null);
        }
      }}
    />
  );
}
