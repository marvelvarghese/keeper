"use client";

import * as React from "react";

const HOLD_MS = 420;

/**
 * A finger kept on a row (keeper-phones KZ-20): what a right click is to a
 * mouse. The tap that would follow is not one. The same is always on a button
 * too, for a keyboard and a screen reader.
 */
export function useHold(onHold: (() => void) | null) {
  const press = React.useRef<{ x: number; y: number; timer: number } | null>(null);
  const held = React.useRef(false);
  const run = React.useRef(onHold);
  run.current = onHold;
  const drop = React.useCallback(() => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  }, []);
  React.useEffect(() => drop, [drop]);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      held.current = false;
      if (!run.current || e.pointerType === "mouse" || !e.isPrimary) return;
      drop();
      press.current = {
        x: e.clientX,
        y: e.clientY,
        timer: window.setTimeout(() => {
          press.current = null;
          held.current = true;
          navigator.vibrate?.(10);
          run.current?.();
        }, HOLD_MS),
      };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 9) drop();
    },
    onPointerUp: drop,
    onPointerCancel: drop,
    onContextMenu: (e: React.MouseEvent) => {
      // Android's own long press: the menu has come already.
      if (press.current || held.current) e.preventDefault();
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (!held.current) return;
      held.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
