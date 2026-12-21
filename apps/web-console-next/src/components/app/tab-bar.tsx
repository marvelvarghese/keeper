"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, FileText, Home, Plus, Search, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { isNavActive } from "@/lib/nav";
import { workspaceHomePath, workspaceMeetingsPath, workspacePagesPath } from "@/lib/routes";
import { useFrame } from "./frame-context";

const TAB =
  "flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-[3px] text-xs font-semibold text-muted-foreground";

/**
 * A phone's tabs (KP-15), as the design canvas draws them: Home, Meetings,
 * New note as the one ink pill in the middle, Pages and Find. The page tree
 * and settings stay in the drawer the top bar opens. Hidden from 768px up,
 * where the sidebar does this.
 */
export function TabBar() {
  const { workspace, openCapture, openSearch } = useFrame();
  const pathname = usePathname() ?? "";
  const link = (href: string, label: string, Icon: LucideIcon) => {
    const current = isNavActive(pathname, href);
    return (
      <Link href={href} aria-current={current ? "page" : undefined} className={cn(TAB, current && "text-foreground")}>
        <span className="flex h-8 items-center" aria-hidden>
          <Icon className="h-6 w-6" strokeWidth={current ? 2.2 : 1.8} />
        </span>
        {label}
      </Link>
    );
  };
  return (
    <nav aria-label="Workspace" className="app-tabbar flex shrink-0 items-center border-t bg-background px-2.5 pb-[calc(env(safe-area-inset-bottom)+6px)] pt-1.5 md:hidden">
      {link(workspaceHomePath(workspace.slug), "Home", Home)}
      {link(workspaceMeetingsPath(workspace.slug), "Meetings", CalendarDays)}
      <button type="button" onClick={openCapture} className={cn(TAB, "text-foreground")}>
        <span className="flex h-8 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground" aria-hidden>
          <Plus className="h-5 w-5" strokeWidth={2.4} />
        </span>
        New note
      </button>
      {link(workspacePagesPath(workspace.slug), "Pages", FileText)}
      <button type="button" onClick={openSearch} className={TAB}>
        <span className="flex h-8 items-center" aria-hidden>
          <Search className="h-6 w-6" strokeWidth={1.8} />
        </span>
        Find
      </button>
    </nav>
  );
}
