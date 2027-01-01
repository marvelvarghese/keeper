"use client";

import * as React from "react";
import { stackAfter, type Way } from "@/lib/phone/stack";

/** How deep a phone is in (lib/phone/stack.ts): whether the screen has a way back, and the word that the next one starts anew. */
export function useStack(pathname: string): { pushed: boolean; fromRoot: () => void } {
  const way = React.useRef<Way>("link");
  const shown = React.useRef(pathname);
  const [stack, setStack] = React.useState<readonly string[]>([pathname]);
  React.useEffect(() => {
    // Said until the next screen is drawn, however long that takes. A step
    // back within the page (its hash, a panel) draws none.
    const back = () => {
      if (window.location.pathname !== shown.current) way.current = "history";
    };
    // Chosen where the screen already is, "root" says nothing of what is
    // pressed after it.
    const press = () => {
      if (way.current === "root") way.current = "link";
    };
    // Before the router's own listener: React draws the page gone back to at
    // once, between that one and the next.
    window.addEventListener("popstate", back, true);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", press, true);
    return () => {
      window.removeEventListener("popstate", back, true);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", press, true);
    };
  }, []);
  React.useEffect(() => {
    const by = way.current;
    way.current = "link";
    shown.current = pathname;
    setStack((cur) => stackAfter(cur, pathname, by));
  }, [pathname]);
  const fromRoot = React.useCallback(() => {
    way.current = "root";
  }, []);
  return { pushed: stack.length > 1, fromRoot };
}
