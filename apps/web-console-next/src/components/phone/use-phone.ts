"use client";

import * as React from "react";
import { PHONE } from "./use-side-menu";

function subscribe(change: () => void) {
  const media = window.matchMedia(PHONE);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

/** Under 768px, for what a phone has in place of something else, not beside it. */
export function usePhone(): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}
