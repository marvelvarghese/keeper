"use client";

import * as React from "react";
import { Menu } from "lucide-react";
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
}: {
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
      className={cn(
        "app-topbar flex h-11 shrink-0 items-center gap-1 border-b px-3 transition-colors",
        scrolled ? "border-border bg-background" : "border-transparent",
      )}
    >
      {/* Shown under 768px (the drawer) and whenever the sidebar is collapsed;
          the stylesheet decides, from <html data-sidebar>. */}
      <Tooltip label="Open sidebar" shortcut={sidebarHint}>
        <button
          type="button"
          onClick={onOpenSidebar}
          aria-label="Open sidebar"
          className="app-sidebar-open -ml-1 h-10 w-10 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected md:ml-0 md:h-7 md:w-7 md:touch:h-9 md:touch:w-9"
        >
          <Menu className="h-[18px] w-[18px]" aria-hidden />
        </button>
      </Tooltip>
      <div ref={titleSlotRef} className="flex min-w-0 flex-1 items-center truncate px-1 text-sm">
        {/* In its own element: a bare string here is written with textContent,
            which wipes a breadcrumb still portaled in, and React then throws
            as the page leaves (KG-32). */}
        {title ? <span className="truncate">{title}</span> : null}
      </div>
      <SyncIndicator unsynced={unsynced} {...(onOpenUnsynced ? { onOpenUnsynced } : {})} />
      <div ref={actionsSlotRef} className="flex shrink-0 items-center gap-0.5 empty:hidden">
        {actions}
      </div>
    </header>
  );
}
