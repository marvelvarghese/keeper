"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import type { Beside, BesideAt } from "@/lib/beside";

/** Who draws in a card's side panel, one at a time. */
export interface PanelHost {
  owner: string | null;
  slot: HTMLElement | null;
  /** False: what is there stays (the panel opened by itself, or a recording would end). */
  claim: (owner: string, close: () => void, auto: boolean) => boolean;
  release: (owner: string) => void;
}

/** The second card (KL-1), for every screen in the frame. */
export interface BesideFrame {
  shown: Beside;
  /** Is there room for a second card, and may this person open one? */
  canOpen: () => boolean;
  /** Opens a page beside the main one; where there is no room, on the main card. */
  openPage: (pageId: string, hash?: string) => void;
  close: () => void;
  panels: PanelHost;
}

const NO_PANELS: PanelHost = { owner: null, slot: null, claim: () => false, release: () => undefined };
const BesideContext = React.createContext<BesideFrame>({
  shown: null,
  canOpen: () => false,
  openPage: () => undefined,
  close: () => undefined,
  panels: NO_PANELS,
});
export const BesideProvider = BesideContext.Provider;

export function useBeside(): BesideFrame {
  return React.useContext(BesideContext);
}

/** Set inside the second card, where a page does not read the window's address. */
export interface CardPlace {
  /** A new object each time something is asked of the card, also at the same place. */
  at: BesideAt;
  panels: PanelHost;
  /** A recording made in this card: Esc and other pages then leave it alone. */
  setRecording: (on: boolean) => void;
}
const PlaceContext = React.createContext<CardPlace | null>(null);
export const PlaceProvider = PlaceContext.Provider;

/** The second card this is drawn in, or null on the main one. */
export function useCardPlace(): CardPlace | null {
  return React.useContext(PlaceContext);
}

/**
 * A side panel of a page (comments, history, a transcript). On the main card
 * it is drawn in the second one; in the second card, over its page. Returns
 * where to portal it, null while there is nowhere.
 */
export function useSidePanel(open: boolean, close: () => void, opensItself?: () => boolean): HTMLElement | null {
  const frame = useBeside().panels;
  const place = useCardPlace();
  const { claim, release, owner, slot } = place?.panels ?? frame;
  const id = React.useId();
  const now = React.useRef({ close, opensItself });
  now.current = { close, opensItself };
  React.useEffect(() => {
    if (!open) return;
    if (!claim(id, () => now.current.close(), now.current.opensItself?.() ?? false)) {
      now.current.close();
      return;
    }
    return () => release(id);
  }, [open, id, claim, release]);
  return open && owner === id ? slot : null;
}

/** A panel, where useSidePanel says. */
export function SidePanel({ slot, children }: { slot: HTMLElement | null; children: React.ReactNode }) {
  return slot ? <>{createPortal(children, slot)}</> : null;
}

/** The place in the page an address names (`#…`): on arrival, and each time it is asked for. */
export function usePlaceHash(ready: boolean, onHash: (hash: string) => void): void {
  const at = useCardPlace()?.at;
  const fn = React.useRef(onHash);
  fn.current = onHash;
  React.useEffect(() => {
    if (!ready) return;
    if (at) {
      fn.current(at.hash);
      return;
    }
    const go = () => fn.current(window.location.hash);
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [ready, at]);
}
