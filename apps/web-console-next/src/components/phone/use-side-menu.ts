"use client";

import * as React from "react";
import { BROWSER_EDGE, axisOf, menuWidth, opensAt, pulledTo, speedOf, type Sample } from "@/lib/phone/pull";
import { MENU_SPRING, reducedMotion, runSpring } from "@/lib/phone/spring";

export const PHONE = "(max-width: 767px)";

/** The page's corners once it is aside. */
const CORNER = 36;

interface Pull {
  id: number;
  x: number;
  y: number;
  /** Where the page was when it was taken. */
  from: number;
  held: boolean;
  trail: Sample[];
}

/** Is `el` inside something, up to the frame, that itself moves sideways? */
function insideSideways(el: Element, frame: Element): boolean {
  for (let at: Element | null = el; at && at !== frame; at = at.parentElement) {
    if (at.scrollWidth <= at.clientWidth + 2) continue;
    const overflow = getComputedStyle(at).overflowX;
    if (overflow === "auto" || overflow === "scroll") return true;
  }
  return false;
}

function isEditable(el: Element | null): boolean {
  return el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement);
}

function installed(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches;
}

/**
 * The phone's side menu (keeper-phones KZ-2): the sidebar lies under the page,
 * and the page is a card that a finger moves aside. It moves on the elements
 * themselves, never through React, so it keeps to the finger; React only knows
 * whether it is open. Under 768px only: above it the sidebar is docked and
 * none of this touches it.
 */
export function useSideMenu() {
  const frame = React.useRef<HTMLDivElement>(null);
  const card = React.useRef<HTMLDivElement>(null);
  const menu = React.useRef<HTMLElement>(null);
  const veil = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = React.useState(false);
  const openRef = React.useRef(false);
  const at = React.useRef(0);
  const stop = React.useRef<(() => void) | null>(null);
  const opener = React.useRef<HTMLElement | null>(null);

  /** Puts the page `x` px aside. At 0 nothing of this is left on the elements. */
  const place = React.useCallback((x: number) => {
    at.current = x;
    const f = frame.current;
    if (!f) return;
    // On the three that move, not as a variable on the frame: that would make
    // the browser look at every element of a long page again on each frame.
    const page = card.current?.style;
    const under = menu.current?.style;
    const shade = veil.current?.style;
    if (x === 0) {
      delete f.dataset.menu;
      page?.removeProperty("transform");
      page?.removeProperty("border-radius");
      under?.removeProperty("transform");
      under?.removeProperty("opacity");
      shade?.removeProperty("opacity");
      return;
    }
    const part = Math.min(1, x / menuWidth(f.clientWidth));
    f.dataset.menu = "";
    page?.setProperty("transform", `translate3d(${x}px, 0, 0)`);
    page?.setProperty("border-radius", `${Math.min(1, part * 1.6) * CORNER}px`);
    under?.setProperty("transform", `translate3d(${(part - 1) * 44}px, 0, 0)`);
    under?.setProperty("opacity", String(0.25 + 0.75 * part));
    shade?.setProperty("opacity", String(part));
  }, []);

  const settle = React.useCallback(
    (next: boolean, speed = 0) => {
      const f = frame.current;
      if (!f) return;
      stop.current?.();
      stop.current = null;
      const to = next ? menuWidth(f.clientWidth) : 0;
      // Shown from the first moment: what is hidden cannot take the focus.
      if (next && at.current === 0) place(0.01);
      if (next && !openRef.current) {
        // Safari gives no focus to a button that is tapped.
        const focused = document.activeElement;
        opener.current = focused instanceof HTMLElement && focused !== document.body ? focused : f.querySelector<HTMLElement>(".app-sidebar-open");
      }
      if (next !== openRef.current) {
        openRef.current = next;
        setOpen(next);
      }
      if (reducedMotion() || at.current === to) place(to);
      else stop.current = runSpring({ x: at.current, v: speed * 1000 }, to, MENU_SPRING, place, () => (stop.current = null));
    },
    [place],
  );
  const show = React.useCallback(() => settle(true), [settle]);
  const hide = React.useCallback(() => {
    if (openRef.current) settle(false);
  }, [settle]);

  // The focus goes in with the menu, and back to what opened it.
  const was = React.useRef(false);
  React.useEffect(() => {
    if (open) menu.current?.focus({ preventScroll: true });
    else if (was.current) {
      // Unless something else has it by now, such as the page just chosen.
      const now = document.activeElement;
      if (now === document.body || now === veil.current || menu.current?.contains(now)) opener.current?.focus({ preventScroll: true });
    }
    was.current = open;
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // Not the Escape of a menu or a dialog opened from here.
      if (e.key === "Escape" && !e.defaultPrevented && frame.current?.contains(document.activeElement)) hide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, hide]);

  // A phone turned sideways, a window dragged wider: the sidebar is docked there.
  React.useEffect(() => {
    const phone = window.matchMedia(PHONE);
    const onChange = () => {
      stop.current?.();
      stop.current = null;
      if (!phone.matches) {
        openRef.current = false;
        setOpen(false);
        place(0);
      } else if (frame.current) place(openRef.current ? menuWidth(frame.current.clientWidth) : 0);
    };
    phone.addEventListener("change", onChange);
    window.addEventListener("resize", onChange);
    return () => {
      phone.removeEventListener("change", onChange);
      window.removeEventListener("resize", onChange);
      stop.current?.();
    };
  }, [place]);

  // The finger. On the elements themselves: what a dialog or a menu portals
  // elsewhere bubbles through React's tree, and is not the page.
  React.useEffect(() => {
    const f = frame.current;
    if (!f) return;
    const phone = window.matchMedia(PHONE);
    let pull: Pull | null = null;
    let quietUntil = 0;

    const down = (e: PointerEvent) => {
      if (pull || !phone.matches || e.pointerType === "mouse" || !e.isPrimary || !(e.target instanceof Element)) return;
      if (e.target.closest("[data-no-pull]")) return;
      if (!openRef.current) {
        if (!installed() && (e.clientX < BROWSER_EDGE || e.clientX > window.innerWidth - BROWSER_EDGE)) return;
        if (isEditable(document.activeElement) || insideSideways(e.target, f)) return;
      }
      pull = { id: e.pointerId, x: e.clientX, y: e.clientY, from: at.current, held: false, trail: [] };
    };
    const move = (e: PointerEvent) => {
      if (!pull || e.pointerId !== pull.id) return;
      const dx = e.clientX - pull.x;
      if (!pull.held) {
        const axis = axisOf(dx, e.clientY - pull.y);
        if (axis === null) return;
        if (axis === "along" || (pull.from === 0 && dx < 0)) {
          pull = null;
          return;
        }
        pull.held = true;
        // Taken where it is now: the spring may have moved it since.
        stop.current?.();
        stop.current = null;
        pull.from = at.current;
        pull.x = e.clientX;
        try {
          f.setPointerCapture(e.pointerId);
        } catch {
          // The finger has just left: `up` follows.
        }
      }
      pull.trail.push({ t: e.timeStamp, x: e.clientX });
      if (pull.trail.length > 8) pull.trail.shift();
      const width = menuWidth(f.clientWidth);
      const before = at.current > width / 2;
      place(Math.max(pulledTo(pull.from + e.clientX - pull.x, width), 0.01));
      if (before !== at.current > width / 2) navigator.vibrate?.(8);
    };
    const up = (e: PointerEvent) => {
      if (!pull || e.pointerId !== pull.id) return;
      const { held, trail } = pull;
      pull = null;
      if (!held) return;
      quietUntil = performance.now() + 80;
      // The browser took the touch for itself: back to where it was.
      if (e.type === "pointercancel") return settle(openRef.current);
      const speed = speedOf(trail, e.timeStamp);
      settle(opensAt(at.current, speed, menuWidth(f.clientWidth)), speed);
    };
    // A pull that ends over a link is not a tap on it.
    const click = (e: MouseEvent) => {
      if (performance.now() >= quietUntil) return;
      e.preventDefault();
      e.stopPropagation();
    };
    f.addEventListener("pointerdown", down);
    f.addEventListener("pointermove", move);
    f.addEventListener("pointerup", up);
    f.addEventListener("pointercancel", up);
    f.addEventListener("click", click, true);
    return () => {
      f.removeEventListener("pointerdown", down);
      f.removeEventListener("pointermove", move);
      f.removeEventListener("pointerup", up);
      f.removeEventListener("pointercancel", up);
      f.removeEventListener("click", click, true);
    };
  }, [place, settle]);

  return { frame, card, menu, veil, open, show, hide };
}
