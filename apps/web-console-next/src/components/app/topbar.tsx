"use client";

import * as React from "react";
import { ArrowLeft, ChevronLeft, Menu } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { useShortcutHint } from "@/lib/use-shortcut-hint";
import { SyncIndicator } from "./sync-indicator";

/**
 * The content area's top bar: 44px, transparent, the breadcrumb on the left
 * and the page's actions on the right. It has no bottom border until the page
 * under it has scrolled.
 *
 * `title` is the breadcrumb for now (the screen's name); `actions` is where a
 * page's quiet icon buttons go.
 *
 * On a phone (KZ-20) it lies over the page with nothing behind it: round
 * buttons, and the page's own `name` once its title has gone up under them.
 */
export function Topbar({
  title,
  actions,
  scrolled,
  onOpenSidebar,
  titleSlotRef,
  actionsSlotRef,
  unsynced = 0,
  onOpenUnsynced,
  name = null,
  onBack,
  tools,
}: {
  /** A phone: the title that has scrolled away, in the middle of the bar. */
  name?: string | null;
  /** A phone: the way back from a screen opened from another, where the menu's button is otherwise. */
  onBack?: (() => void) | undefined;
  /** A phone: the screen's own buttons. */
  tools?: React.ReactNode;
  /** How many pages have changes the server refused (KN-4), and how to see them. */
  unsynced?: number;
  onOpenUnsynced?: () => void;
  title: string;
  actions?: React.ReactNode;
  scrolled: boolean;
  onOpenSidebar: () => void;
  /** Where a screen portals its breadcrumb (see Frame.topbar). */
  titleSlotRef?: React.Ref<HTMLDivElement>;
  /** Where a screen portals its actions. */
  actionsSlotRef?: React.Ref<HTMLDivElement>;
}) {
  const sidebarHint = useShortcutHint("\\");
  return (
    <header
      data-scrolled={scrolled ? "" : undefined}
      data-named={name ? "" : undefined}
      data-tauri-drag-region
      className={cn(
        "app-topbar flex h-11 shrink-0 items-center gap-1 border-b px-3 transition-colors",
        scrolled ? "border-border bg-background" : "border-transparent",
      )}
    >
      {onBack ? (
        <button type="button" onClick={onBack} aria-label="Back" className="head-button md:hidden">
          <ChevronLeft className="not-android h-6 w-6" aria-hidden />
          <ArrowLeft className="only-android h-6 w-6" aria-hidden />
        </button>
      ) : null}
      {/* Shown under 768px (the side menu) and whenever the sidebar is collapsed;
          the stylesheet decides, from <html data-sidebar>. */}
      <Tooltip label="Open sidebar" shortcut={sidebarHint}>
        <button
          type="button"
          onClick={onOpenSidebar}
          aria-label="Open sidebar"
          className={cn("app-sidebar-open head-button h-10 w-10 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected md:ml-0 md:h-7 md:w-7 md:touch:h-9 md:touch:w-9", onBack && "max-md:hidden")}
        >
          <Menu className="hidden h-[18px] w-[18px] md:block" aria-hidden />
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" className="h-[22px] w-[22px] md:hidden" aria-hidden>
            <path d="M4 8.5h16M4 15.5h10" />
          </svg>
        </button>
      </Tooltip>
      <div ref={titleSlotRef} data-tauri-drag-region className="app-topbar-path flex min-w-0 flex-1 items-center truncate px-1 text-sm">
        {/* In an element of its own: a screen portals its breadcrumb into this
            box, and React writes a bare string by replacing all the box holds. */}
        {title ? <span className="truncate">{title}</span> : null}
      </div>
      <span className="app-topbar-name md:hidden" aria-hidden>
        {name}
      </span>
      <SyncIndicator unsynced={unsynced} {...(onOpenUnsynced ? { onOpenUnsynced } : {})} />
      {tools}
      <div ref={actionsSlotRef} className="app-topbar-actions flex shrink-0 items-center gap-0.5 empty:hidden">
        {actions}
      </div>
    </header>
  );
}
