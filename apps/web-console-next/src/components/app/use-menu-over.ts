"use client";

import * as React from "react";

/** The pointer this close to the window's edge has not left the menu. */
const EDGE = 9;
/** Opened from the menu, drawn elsewhere: a press there is not a press outside it. */
const ELSEWHERE = '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], .app-sidebar-open';

/**
 * The side menu on a window without room for it, or put away (KL-1): over the
 * page, from the button, the keys or the pointer at the window's left edge. It
 * goes with the pointer, a press elsewhere, Escape, or another page.
 */
export function useMenuOver(menu: React.RefObject<HTMLElement | null>) {
  const [open, setOpen] = React.useState(false);
  const back = React.useRef<HTMLElement | null>(null);
  const show = React.useCallback(() => {
    back.current = document.activeElement as HTMLElement | null;
    setOpen(true);
    setTimeout(() => menu.current?.focus({ preventScroll: true }), 0);
  }, [menu]);
  const hide = React.useCallback(() => setOpen(false), []);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (menu.current?.contains(at) || at?.closest(ELSEWHERE)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return;
      // Nothing under the menu closes with it.
      e.preventDefault();
      setOpen(false);
      if (back.current?.isConnected) back.current.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, menu]);

  const edge = React.useMemo(
    () => ({
      onPointerEnter: (e: React.PointerEvent) => {
        if (e.pointerType === "mouse" && e.buttons === 0) setOpen(true);
      },
    }),
    [],
  );
  const leave = React.useMemo(
    () => ({
      onPointerLeave: (e: React.PointerEvent) => {
        if (e.pointerType !== "mouse" || e.clientX <= EDGE) return;
        // A menu of a row, or a name being typed, keeps it.
        if (menu.current?.querySelector('[aria-haspopup][data-state="open"], input:focus, [data-dragging]')) return;
        setOpen(false);
      },
    }),
    [menu],
  );
  return { open, show, hide, edge, menu: leave };
}
