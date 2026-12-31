"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { axisOf, speedOf, type Sample } from "@/lib/phone/pull";
import { rowAt, rowStaysOpen, ROW_ACTIONS } from "@/lib/phone/row";
import { reducedMotion, ROW_SPRING, runSpring } from "@/lib/phone/spring";

/** The one row that is open: opening another closes it. */
let shut: (() => void) | null = null;

/**
 * A row that a finger slides to the left to show its buttons (keeper-phones
 * KZ-4). The buttons are always there for a screen reader and the keyboard;
 * the row steps aside for them when they have the focus. A slide to the right
 * from rest is the page's own: the side menu.
 */
export function SwipeRow({ actions, children, className }: { actions: (close: () => void) => React.ReactNode; children: React.ReactNode; className?: string }) {
  const row = React.useRef<HTMLDivElement>(null);
  const under = React.useRef<HTMLDivElement>(null);
  const at = React.useRef(0);
  const stop = React.useRef<(() => void) | null>(null);
  const pull = React.useRef<{ id: number; x: number; y: number; from: number; held: boolean; trail: Sample[] } | null>(null);
  const quietUntil = React.useRef(0);

  const place = React.useCallback((x: number) => {
    at.current = x;
    const el = row.current;
    if (!el) return;
    if (x === 0) el.style.removeProperty("transform");
    else el.style.transform = `translate3d(${x}px, 0, 0)`;
    under.current?.toggleAttribute("data-shown", x !== 0);
  }, []);
  const settle = React.useCallback(
    (open: boolean, speed = 0) => {
      stop.current?.();
      stop.current = null;
      const to = open ? -ROW_ACTIONS : 0;
      row.current?.toggleAttribute("data-no-pull", open);
      if (open) {
        if (shut !== close.current) shut?.();
        shut = close.current;
      } else if (shut === close.current) shut = null;
      if (reducedMotion() || at.current === to) place(to);
      else stop.current = runSpring({ x: at.current, v: speed * 1000 }, to, ROW_SPRING, place, () => (stop.current = null));
    },
    [place],
  );
  const close = React.useRef(() => settle(false));

  // A tap anywhere else, or the page moving, puts the row back.
  React.useEffect(() => {
    const away = (e: Event) => {
      if (at.current === 0 || shut !== close.current) return;
      if (e.type === "pointerdown" && e.target instanceof Node && row.current?.parentElement?.contains(e.target)) return;
      close.current();
    };
    const mine = close.current;
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("scroll", away, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("scroll", away, true);
      stop.current?.();
      if (shut === mine) shut = null;
    };
  }, []);

  const up = (e: React.PointerEvent) => {
    const p = pull.current;
    if (!p || p.id !== e.pointerId) return;
    pull.current = null;
    if (!p.held) return;
    quietUntil.current = performance.now() + 80;
    if (e.type === "pointercancel") return settle(p.from !== 0);
    const speed = speedOf(p.trail, e.timeStamp);
    settle(rowStaysOpen(at.current, speed), speed);
  };

  return (
    <div className={cn("relative overflow-hidden", className)}>
      <div
        ref={under}
        className="swipe-actions absolute inset-y-0 right-0 flex"
        style={{ width: ROW_ACTIONS }}
        onFocus={(e) => {
          if (e.target.matches(":focus-visible")) settle(true);
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) settle(false);
        }}
      >
        {actions(close.current)}
      </div>
      <div
        ref={row}
        className="relative bg-background"
        onPointerDown={(e) => {
          if (pull.current || e.pointerType === "mouse" || !e.isPrimary) return;
          pull.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: at.current, held: false, trail: [] };
        }}
        onPointerMove={(e) => {
          const p = pull.current;
          if (!p || p.id !== e.pointerId) return;
          const dx = e.clientX - p.x;
          if (!p.held) {
            const axis = axisOf(dx, e.clientY - p.y);
            if (axis === null) return;
            if (axis === "along" || (p.from === 0 && dx > 0)) {
              pull.current = null;
              return;
            }
            p.held = true;
            p.x = e.clientX;
            stop.current?.();
            stop.current = null;
            p.from = at.current;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // The finger has just left: `up` follows.
            }
          }
          p.trail.push({ t: e.timeStamp, x: e.clientX });
          if (p.trail.length > 8) p.trail.shift();
          place(rowAt(p.from, e.clientX - p.x));
        }}
        onPointerUp={up}
        onPointerCancel={up}
        onClickCapture={(e) => {
          // A slide that ends over the link is not a tap on it; a tap on an open row closes it.
          if (performance.now() < quietUntil.current || at.current !== 0) {
            e.preventDefault();
            e.stopPropagation();
            if (performance.now() >= quietUntil.current) settle(false);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
