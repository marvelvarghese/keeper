"use client";

import * as React from "react";
import { stackAfter, type Way } from "@/lib/phone/stack";

/** How deep a phone is in (lib/phone/stack.ts): whether the screen has a way back, and the word that the next one starts anew. */
export function useStack(pathname: string): { pushed: boolean; fromRoot: () => void } {
  const way = React.useRef<Way>("link");
  const timer = React.useRef(0);
  const say = React.useCallback((next: Way) => {
    way.current = next;
    // What changes no address (Settings, a step within the page) says nothing of the next one.
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => (way.current = "link"), 1500);
  }, []);
  const [stack, setStack] = React.useState<readonly string[]>([pathname]);
  React.useEffect(() => {
    const back = () => say("history");
    // Before the router's own listener: React draws the page gone back to at
    // once, between that one and the next.
    window.addEventListener("popstate", back, true);
    return () => window.removeEventListener("popstate", back, true);
  }, [say]);
  React.useEffect(() => {
    const by = way.current;
    way.current = "link";
    setStack((cur) => stackAfter(cur, pathname, by));
  }, [pathname]);
  const fromRoot = React.useCallback(() => say("root"), [say]);
  return { pushed: stack.length > 1, fromRoot };
}
