"use client";

import * as React from "react";
import type { PanelHost } from "./beside";

/**
 * One side panel at a time. `mayOpenItself` false: a panel the person did not
 * ask for (a transcript that became ready) stays closed.
 */
export function usePanelHost(mayOpenItself: boolean) {
  const [owner, setOwner] = React.useState<string | null>(null);
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const holder = React.useRef<{ id: string; close: () => void } | null>(null);
  const claim = React.useCallback<PanelHost["claim"]>(
    (id, close, auto) => {
      if (auto && !mayOpenItself) return false;
      const before = holder.current;
      holder.current = { id, close };
      if (before && before.id !== id) before.close();
      setOwner(id);
      return true;
    },
    [mayOpenItself],
  );
  const release = React.useCallback<PanelHost["release"]>((id) => {
    if (holder.current?.id !== id) return;
    holder.current = null;
    setOwner(null);
  }, []);
  const panels = React.useMemo<PanelHost>(() => ({ owner, slot, claim, release }), [owner, slot, claim, release]);
  return { panels, setSlot, holder };
}
