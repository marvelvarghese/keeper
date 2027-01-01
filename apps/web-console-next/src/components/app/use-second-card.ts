"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { PHONE } from "@/components/phone/use-side-menu";
import { useToast } from "@/components/ui/toast";
import { backBeside, besideAfterMove, besideFromSearch, goBeside, openBeside, searchWithBeside, stepBeside, type Beside, type BesideAt } from "@/lib/beside";
import { pagePath } from "@/lib/routes";
import type { BesideFrame, PanelHost } from "./beside";
import { usePanelHost } from "./use-panel-host";

/** Something that takes Escape for itself is open. */
const ON_TOP = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-menu-over]';

/**
 * What is beside the page (KL-1): a page, Ask, or a side panel of the main
 * page, one at a time. The page beside is also in the address (`?beside=`), so
 * a reload and a shared link bring both back. `allowed` is false for a guest,
 * whose pages are opened one at a time.
 */
export function useSecondCard({ slug, pathname, pageId, allowed }: { slug: string; pathname: string; pageId: string | null; allowed: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [shown, setShown] = React.useState<Beside>(null);
  const now = React.useRef({ shown, slug, pageId, allowed, router });
  now.current = { shown, slug, pageId, allowed, router };
  const card = React.useRef<HTMLElement>(null);
  const host = usePanelHost(true);
  const { holder } = host;

  // A page in the second card that is recording is left alone: another in its
  // place would end the recording without a word.
  const recording = React.useRef(false);
  const onRecording = React.useCallback((on: boolean) => {
    recording.current = on;
  }, []);
  const busy = React.useCallback(() => {
    if (!recording.current) return false;
    toast("The page beside is recording. Stop it or close it first.");
    return true;
  }, [toast]);

  const canOpen = React.useCallback(() => now.current.allowed && !window.matchMedia(PHONE).matches, []);
  /** The focus comes in with a card, and goes back to where it was. */
  const before = React.useRef<HTMLElement | null>(null);

  const show = React.useCallback(
    (next: Beside) => {
      if (next?.kind !== "panel") holder.current?.close();
      if (next?.kind !== "page") recording.current = false;
      setShown(next);
    },
    [holder],
  );

  const openPage = React.useCallback<BesideFrame["openPage"]>(
    (id, hash = "") => {
      if (!canOpen()) return now.current.router.push(pagePath(now.current.slug, id) + hash);
      const cur = now.current.shown;
      const next = openBeside(cur, id, hash, now.current.pageId);
      if (next === cur) return;
      if (next?.kind === "page" && !(cur?.kind === "page" && cur.at.pageId === id) && busy()) return;
      if (cur?.kind !== "page") before.current = document.activeElement as HTMLElement | null;
      show(next);
      setTimeout(() => card.current?.focus({ preventScroll: true }), 0);
    },
    [canOpen, busy, show],
  );
  const goTo = React.useCallback(
    (to: BesideAt) => {
      // The page on the main card is never open twice: its link goes to the place in it.
      if (to.pageId === now.current.pageId) return now.current.router.push(pagePath(now.current.slug, to.pageId) + to.hash);
      const cur = now.current.shown;
      if (!(cur?.kind === "page" && cur.at.pageId === to.pageId) && busy()) return;
      show(goBeside(cur, to.pageId, to.hash));
    },
    [busy, show],
  );
  const step = React.useCallback(
    (id: string) => {
      if (id !== now.current.pageId && !busy()) show(stepBeside(now.current.shown, id));
    },
    [busy, show],
  );
  const goBack = React.useCallback(() => {
    if (!busy()) show(backBeside(now.current.shown));
  }, [busy, show]);
  const close = React.useCallback(() => {
    if (now.current.shown === null) return;
    const page = now.current.shown.kind === "page";
    show(null);
    if (page && before.current?.isConnected) before.current.focus({ preventScroll: true });
    before.current = null;
  }, [show]);

  /** False while a recording keeps the card. */
  const openAsk = React.useCallback(() => {
    if (now.current.shown?.kind !== "ask" && busy()) return false;
    show({ kind: "ask" });
    return true;
  }, [busy, show]);

  const claimHost = host.panels.claim;
  const claim = React.useCallback<PanelHost["claim"]>(
    (owner, closeIt, auto) => {
      const cur = now.current.shown;
      if (auto && cur !== null && cur.kind !== "panel") return false;
      if (busy()) return false;
      claimHost(owner, closeIt, auto);
      setShown({ kind: "panel", owner });
      return true;
    },
    [busy, claimHost],
  );
  const releaseHost = host.panels.release;
  const release = React.useCallback<PanelHost["release"]>(
    (owner) => {
      releaseHost(owner);
      setShown((cur) => (cur?.kind === "panel" && cur.owner === owner ? null : cur));
    },
    [releaseHost],
  );

  // The main card moved on.
  React.useEffect(() => setShown((cur) => besideAfterMove(cur, pageId)), [pageId]);

  // --- The address ------------------------------------------------------------
  const read = React.useRef(false);
  React.useEffect(() => {
    if (!allowed || window.matchMedia(PHONE).matches) return;
    if (!read.current) {
      read.current = true;
      const asked = besideFromSearch(window.location.search, pageId);
      if (asked && shown === null) return setShown(asked);
    }
    const search = searchWithBeside(window.location.search, shown);
    if (search === window.location.search) return;
    window.history.replaceState(null, "", `${window.location.pathname}${search}${window.location.hash}`);
  }, [allowed, shown, pathname, pageId]);

  // --- Escape -------------------------------------------------------------------
  const pageBeside = shown?.kind === "page";
  React.useEffect(() => {
    if (!pageBeside) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || recording.current) return;
      const at = document.activeElement;
      // A field gives up its own change first, and the main page's words are not this card's.
      if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) return;
      if (at instanceof HTMLElement && at.isContentEditable && !card.current?.contains(at)) return;
      // The card's own panel closes before the card.
      if (document.querySelector(ON_TOP) || card.current?.querySelector(".app-beside-over:not(:empty)")) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageBeside, close]);

  const { owner, slot } = host.panels;
  const frame = React.useMemo<BesideFrame>(
    () => ({ shown, canOpen, openPage, close, panels: { owner, slot, claim, release } }),
    [shown, canOpen, openPage, close, owner, slot, claim, release],
  );
  return { frame, card, setSlot: host.setSlot, goTo, step, goBack, close, openAsk, onRecording };
}
