"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AudioLines, CalendarDays, ChevronsLeft, Home, Search, Settings, SquarePen, UserPlus, type LucideIcon } from "lucide-react";
import { useWaitingForNotesCount } from "@/components/meetings/use-meetings-week";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { canManageMembers } from "@/lib/roles";
import { useShortcutHint } from "@/lib/use-shortcut-hint";
import { buildSidebarNav, isNavActive, type NavIcon, type NavItem } from "@/lib/nav";
import { useFrame } from "./frame-context";
import { WorkspaceSwitcher } from "./workspace-switcher";

const ICONS: Record<NavIcon, LucideIcon> = {
  note: SquarePen,
  search: Search,
  home: Home,
  meeting: AudioLines,
  meetings: CalendarDays,
  settings: Settings,
  invite: UserPlus,
};

// A sidebar row: 30px tall, 4px radius, an 18px icon in the faint colour, the
// label in the secondary colour at medium weight. Hover fills; the current
// row is filled and in the full text colour. On a touch screen (KG-18) the
// row is 40px, a finger's size, and the label 15px.
const ROW =
  "group/row flex h-[30px] w-full touch:h-10 touch:gap-3 touch:text-[15px] items-center gap-2 rounded-sm px-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-hover active:bg-selected";

function Row({
  item,
  onAction,
  onNavigate,
}: {
  item: NavItem;
  onAction: (id: NavItem["id"]) => void;
  onNavigate: (() => void) | undefined;
}) {
  const pathname = usePathname() ?? "";
  const Icon = ICONS[item.icon];
  const content = (
    <>
      <Icon className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
      <span className="flex-1 truncate">{item.label}</span>
      {item.id === "meetings" ? <WaitingBadge /> : null}
    </>
  );
  if (item.kind === "link") {
    const current = isNavActive(pathname, item.href);
    return (
      <Link
        href={item.href}
        onClick={() => onNavigate?.()}
        aria-current={current ? "page" : undefined}
        className={cn(ROW, current && "bg-selected text-foreground hover:bg-selected")}
      >
        {content}
      </Link>
    );
  }
  return (
    <button type="button" className={ROW} onClick={() => onAction(item.id)}>
      {content}
    </button>
  );
}

/**
 * The sidebar's contents, the same docked and in the phone's drawer.
 *
 *   workspace switcher
 *   New note, Search, Home
 *   `pages`                      ← Favorites and the page tree mount here
 *   Settings, Invite members     ← inviting only for owners and admins
 *
 * `pages` is the seam for the page tree: whatever is passed renders between
 * the two groups, in the sidebar's scrolling area (components/pages/sidebar-pages.tsx).
 */
export function Sidebar({
  pages,
  onCollapse,
  onNavigate,
}: {
  pages?: React.ReactNode;
  /** Collapse the docked sidebar; leave unset in the drawer. */
  onCollapse?: () => void;
  /** Called when a row leaves the sidebar (the drawer closes itself on it). */
  onNavigate?: () => void;
}) {
  const { workspace, openSearch, openCapture, openSettings } = useFrame();
  // The person's role comes with the workspace; nothing is asked to learn it.
  const canInvite = canManageMembers(workspace.role);
  const nav = React.useMemo(
    () => buildSidebarNav(workspace.slug, { canInvite }),
    [workspace.slug, canInvite],
  );
  const sidebarHint = useShortcutHint("\\");
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);

  const onAction = (id: NavItem["id"]) => {
    onNavigate?.();
    if (id === "note") openCapture();
    else if (id === "search") openSearch();
    else if (id === "meeting") void createMeeting();
    else if (id === "settings") openSettings("account");
    else if (id === "invite") openSettings("members", { focusInvite: true });
  };

  return (
    <div className="group/sidebar flex h-full min-h-0 w-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-0.5 px-2 touch:h-14">
        <WorkspaceSwitcher onNavigate={onNavigate} />
        {onCollapse ? (
          <Tooltip label="Close sidebar" shortcut={sidebarHint}>
            <button
              type="button"
              onClick={onCollapse}
              aria-label="Close sidebar"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-[opacity,background-color] hover:bg-hover hover:text-foreground focus-visible:opacity-100 active:bg-selected group-hover/sidebar:opacity-100"
            >
              <ChevronsLeft className="h-4 w-4" aria-hidden />
            </button>
          </Tooltip>
        ) : null}
      </div>
      <nav
        aria-label="Workspace"
        className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[calc(env(safe-area-inset-bottom)+8px)]"
      >
        <ul className="space-y-px">
          {nav.top.map((item) => (
            <li key={item.id}>
              <Row item={item} onAction={onAction} onNavigate={onNavigate} />
            </li>
          ))}
        </ul>
        {pages}
        <ul className="mt-4 space-y-px">
          {nav.bottom.map((item) => (
            <li key={item.id}>
              <Row item={item} onAction={onAction} onNavigate={onNavigate} />
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

/** The sidebar's shape while the workspace is still loading. */
export function SidebarSkeleton() {
  return (
    <div className="flex h-full w-full flex-col" aria-hidden>
      <div className="flex h-11 items-center gap-2 px-4">
        <span className="h-5 w-5 rounded-sm bg-hover" />
        <span className="h-3 w-28 rounded-sm bg-hover" />
      </div>
      <div className="space-y-px px-2">
        {[64, 48].map((w) => (
          <div key={w} className="flex h-[30px] items-center gap-2 px-2">
            <span className="h-[18px] w-[18px] rounded-sm bg-hover" />
            <span className="h-3 rounded-sm bg-hover" style={{ width: w }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** KG-24: how many of this week's recorded meetings still have no notes. */
function WaitingBadge() {
  const { workspace } = useFrame();
  const count = useWaitingForNotesCount(workspace.id);
  if (!count) return null;
  return (
    <span
      className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] font-semibold text-destructive-foreground"
      aria-label={`${count} waiting for notes`}
    >
      {count}
    </span>
  );
}
