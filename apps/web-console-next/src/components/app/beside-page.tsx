"use client";

import * as React from "react";
import { ArrowDown, ArrowUp, ChevronLeft, PanelLeftOpen, X } from "lucide-react";
import { useRouter } from "next/navigation";
// The card is an address of its own: every link, push and path read inside it
// goes by these, so no screen has to know which card it is on. They are what
// next/navigation itself reads; browser-tests/phone covers them at an upgrade.
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { PageScreen } from "@/components/pages/page-screen";
import { Tooltip } from "@/components/ui/tooltip";
import { besideStep, type BesideAt } from "@/lib/beside";
import { cn } from "@/lib/cn";
import { onRowOrder, rowOrderWith, rowSteps } from "@/lib/row-order";
import { pagePath } from "@/lib/routes";
import { PlaceProvider, type CardPlace } from "./beside";
import { FrameProvider, useFrame } from "./frame-context";
import { usePanelHost } from "./use-panel-host";

const BUTTON =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected md:h-7 md:w-7 touch:h-10 touch:w-10";

/** A page in the second card (KL-1): its own top bar, its own Back, its own links. */
export function BesidePage({
  at,
  canGoBack,
  onGo,
  onStep,
  onBack,
  onClose,
  onRecording,
}: {
  at: BesideAt;
  canGoBack: boolean;
  onGo: (to: BesideAt) => void;
  onStep: (pageId: string) => void;
  onBack: () => void;
  onClose: () => void;
  onRecording: (on: boolean) => void;
}) {
  const frame = useFrame();
  const slug = frame.workspace.slug;
  const main = useRouter();
  const router = React.useMemo<AppRouterInstance>(() => {
    const go = (href: string, otherwise: () => void) => {
      const to = besideStep(href, window.location.origin, slug);
      if (to === "close") onClose();
      else if (to === "main") otherwise();
      else onGo(to);
    };
    return {
      ...main,
      push: (href, options) => go(href, () => main.push(href, options)),
      replace: (href, options) => go(href, () => main.replace(href, options)),
      back: onBack,
      forward: () => undefined,
    };
  }, [main, slug, onGo, onBack, onClose]);

  const [title, setTitle] = React.useState<HTMLDivElement | null>(null);
  const [actions, setActions] = React.useState<HTMLDivElement | null>(null);
  const inner = React.useMemo(() => ({ ...frame, topbar: { title, actions } }), [frame, title, actions]);

  // KL-2: a row of a view on the main card, and the ones before and after it there.
  const order = React.useSyncExternalStore(onRowOrder, () => rowOrderWith(at.pageId), () => null);
  const steps = rowSteps(order, at.pageId);

  const host = usePanelHost(false);
  const place = React.useMemo<CardPlace>(() => ({ at, panels: host.panels, setRecording: onRecording }), [at, host.panels, onRecording]);
  const query = React.useMemo(() => new URLSearchParams(), []);

  const page = React.useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = React.useState(false);
  React.useEffect(() => {
    if (page.current) page.current.scrollTop = 0;
  }, [at.pageId]);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <header className={cn("app-beside-bar flex h-11 shrink-0 items-center gap-0.5 border-b px-2 transition-colors", scrolled ? "border-border" : "border-transparent")}>
        {canGoBack ? (
          <Tooltip label="Back">
            <button type="button" aria-label="Back" className={BUTTON} onClick={onBack}>
              <ChevronLeft className="h-[18px] w-[18px]" aria-hidden />
            </button>
          </Tooltip>
        ) : null}
        {steps ? (
          <div role="group" aria-label={`Row ${steps.at} of ${steps.of}`} className="flex shrink-0 items-center">
            <Tooltip label="Row before">
              <button type="button" aria-label="Row before" disabled={!steps.before} className={cn(BUTTON, "disabled:opacity-40")} onClick={() => steps.before && onStep(steps.before)}>
                <ArrowUp className="h-[18px] w-[18px]" aria-hidden />
              </button>
            </Tooltip>
            <Tooltip label="Next row">
              <button type="button" aria-label="Next row" disabled={!steps.after} className={cn(BUTTON, "disabled:opacity-40")} onClick={() => steps.after && onStep(steps.after)}>
                <ArrowDown className="h-[18px] w-[18px]" aria-hidden />
              </button>
            </Tooltip>
          </div>
        ) : null}
        <div ref={setTitle} className="flex min-w-0 flex-1 items-center truncate px-1 text-sm" />
        <div ref={setActions} className="flex shrink-0 items-center gap-0.5 empty:hidden" />
        <Tooltip label="Make this the main page">
          <button type="button" aria-label="Make this the main page" className={BUTTON} onClick={() => main.push(pagePath(slug, at.pageId))}>
            <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden />
          </button>
        </Tooltip>
        <Tooltip label="Close">
          <button type="button" aria-label="Close the second page" className={BUTTON} onClick={onClose}>
            <X className="h-[18px] w-[18px]" aria-hidden />
          </button>
        </Tooltip>
      </header>
      <div ref={page} data-page-scroll="" className="min-h-0 flex-1 overflow-y-auto" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
        <AppRouterContext.Provider value={router}>
          <PathnameContext.Provider value={pagePath(slug, at.pageId)}>
            <SearchParamsContext.Provider value={query}>
              <FrameProvider value={inner}>
                <PlaceProvider value={place}>
                  <PageScreen pageId={at.pageId} />
                </PlaceProvider>
              </FrameProvider>
            </SearchParamsContext.Provider>
          </PathnameContext.Provider>
        </AppRouterContext.Provider>
      </div>
      <div ref={host.setSlot} className="app-beside-over" />
    </div>
  );
}
