"use client";

import * as React from "react";
import { stackAfter, type Way } from "@/lib/phone/stack";

/** How deep a phone is in (lib/phone/stack.ts): whether the screen has a way back, and the word that the next one starts anew. */
export function useStack(pathname: string): { pushed: boolean; fromRoot: () => void } {
  const way = React.useRef<Way>("link");
  const [stack, setStack] = React.useState<readonly string[]>([pathname]);
  // The screen that is drawn, when it was, and what there was before it.
  const drawn = React.useRef({ path: pathname, at: 0, over: stack, stack });
  React.useEffect(() => {
    const back = (e: PopStateEvent) => {
      const last = drawn.current;
      // Said until the next screen is drawn, however long that takes. A step
      // back within the page (its hash, a panel) draws none.
      if (window.location.pathname !== last.path) way.current = "history";
      // Chromium tells the router first, and React draws the page gone back to
      // before this one hears of it: what it was taken for is put right.
      else if (last.at >= e.timeStamp) {
        last.stack = stackAfter(last.over, last.path, "history");
        setStack(last.stack);
      }
    };
    // Chosen where the screen already is, "root" says nothing of what is
    // pressed after it.
    const press = () => {
      if (way.current === "root") way.current = "link";
    };
    window.addEventListener("popstate", back);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", press, true);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", press, true);
    };
  }, []);
  React.useEffect(() => {
    const by = way.current;
    way.current = "link";
    const over = drawn.current.stack;
    drawn.current = { path: pathname, at: performance.now(), over, stack: stackAfter(over, pathname, by) };
    setStack(drawn.current.stack);
  }, [pathname]);
  const fromRoot = React.useCallback(() => {
    way.current = "root";
  }, []);
  return { pushed: stack.length > 1, fromRoot };
}
