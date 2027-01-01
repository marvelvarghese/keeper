"use client";

import * as React from "react";
import { PHONE } from "./use-side-menu";

/** Pulled this far down, or thrown down this fast (px a ms), a sheet closes. */
const FAR = 110;
const FAST = 0.5;

/** Is `el`, or something around it up to the sheet, scrolled away from its top? */
function scrolledIn(el: Element, sheet: Element): boolean {
  for (let at: Element | null = el; at; at = at.parentElement) {
    if (at.scrollTop > 0) return true;
    if (at === sheet) return false;
  }
  return false;
}

/**
 * A sheet at the foot of a phone follows the finger down and closes when it is
 * let go far enough (keeper-phones KZ-21). Only from the top of what it holds,
 * and not from a field: there a finger chooses words.
 */
export function useSheetPull(close: () => void): (el: HTMLElement | null) => void {
  const fn = React.useRef(close);
  fn.current = close;
  const off = React.useRef<(() => void) | null>(null);
  return React.useCallback((sheet: HTMLElement | null) => {
    off.current?.();
    off.current = null;
    if (!sheet) return;
    let from: { x: number; y: number; at: number } | null = null;
    let moving = false;
    let by = 0;
    const start = (e: TouchEvent) => {
      const touch = e.touches[0];
      const on = e.target instanceof Element ? e.target : null;
      from = null;
      moving = false;
      by = 0;
      if (!touch || !on || e.touches.length > 1 || !window.matchMedia(PHONE).matches || !sheet.contains(on)) return;
      if (on.closest("input, textarea, select, [contenteditable=true], [data-no-pull]") || scrolledIn(on, sheet)) return;
      from = { x: touch.clientX, y: touch.clientY, at: e.timeStamp };
    };
    const move = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!from || !touch) return;
      const dy = touch.clientY - from.y;
      const dx = touch.clientX - from.x;
      if (!moving) {
        if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
        if (dy <= 0 || Math.abs(dx) > dy) {
          from = null;
          return;
        }
        moving = true;
        sheet.style.animation = "none";
        sheet.style.transition = "none";
      }
      e.preventDefault();
      by = Math.max(0, dy);
      sheet.style.transform = `translate3d(0, ${by}px, 0)`;
    };
    const end = (e: TouchEvent) => {
      if (!from || !moving) return;
      const speed = by / Math.max(1, e.timeStamp - from.at);
      from = null;
      moving = false;
      sheet.style.transition = "transform 220ms cubic-bezier(0.3, 1.1, 0.5, 1)";
      if (by > FAR || (by > 30 && speed > FAST)) {
        sheet.style.transform = "translate3d(0, 110%, 0)";
        fn.current();
        // Still here when closing was refused, as while something is being saved.
        window.setTimeout(() => {
          if (sheet.isConnected && sheet.dataset.state !== "closed") sheet.style.removeProperty("transform");
        }, 260);
      } else sheet.style.removeProperty("transform");
    };
    sheet.addEventListener("touchstart", start, { passive: true });
    sheet.addEventListener("touchmove", move, { passive: false });
    sheet.addEventListener("touchend", end);
    sheet.addEventListener("touchcancel", end);
    off.current = () => {
      sheet.removeEventListener("touchstart", start);
      sheet.removeEventListener("touchmove", move);
      sheet.removeEventListener("touchend", end);
      sheet.removeEventListener("touchcancel", end);
    };
  }, []);
}
