"use client";

import * as React from "react";

/**
 * How much of the screen the phone's keyboard covers, as `--keyboard` on the
 * page (keeper-phones KZ-21): what sits at the foot moves up by it. A browser
 * lays a page out behind its keyboard, and only the visual viewport knows.
 */
export function useKeyboard(): void {
  React.useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const root = document.documentElement;
    const measure = () => {
      // Not while it is zoomed in by two fingers: then it is smaller for that.
      const covered = view.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop));
      if (covered > 80) root.style.setProperty("--keyboard", `${covered}px`);
      else root.style.removeProperty("--keyboard");
    };
    view.addEventListener("resize", measure);
    view.addEventListener("scroll", measure);
    measure();
    return () => {
      view.removeEventListener("resize", measure);
      view.removeEventListener("scroll", measure);
      root.style.removeProperty("--keyboard");
    };
  }, []);
}
