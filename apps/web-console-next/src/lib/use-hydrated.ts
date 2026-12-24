"use client";

import * as React from "react";

const never = () => () => undefined;

/**
 * False while React takes over the server's HTML, true from then on (KR-28).
 * A part inside a Suspense boundary is taken over later than the providers, so
 * by then the records kept on this device may have been restored. The server
 * had none, so a render that shows them there does not match its HTML, and
 * React builds the whole part anew. A screen opened inside the app gets true
 * at once.
 */
export function useHydrated(): boolean {
  return React.useSyncExternalStore(never, () => true, () => false);
}
