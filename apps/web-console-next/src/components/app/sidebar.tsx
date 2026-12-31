"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AudioLines, CalendarDays, ChevronsLeft, Home, Inbox, MessageCircle, Plus, Search, Settings, SquarePen, UserPlus, type LucideIcon } from "lucide-react";
import { useWaitingForNotesCount } from "@/components/meetings/use-meetings-week";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { canManageMembers } from "@/lib/roles";
import { useShortcutHint } from "@/lib/use-shortcut-hint";
import { buildSidebarNav, isNavActive, type NavIcon, type NavItem } from "@/lib/nav";
import { useFrame } from "./frame-context";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { InboxPanel } from "./inbox-panel";
import { useInbox } from "@/lib/use-inbox";
import { AT_THE_FOOT } from "@/lib/phone/places";

const ICONS: Record<NavIcon, LucideIcon> = {
  note: SquarePen,
  search: Search,
  chat: MessageCircle,
  home: Home,
  inbox: Inbox,
  meeting: AudioLines,
  meetings: CalendarDays,
  settings: Settings,
  invite: UserPlus,
};

// A sidebar row, as the design canvas draws its rail (KP-12): 34px tall,
// 10px corners, an 18px icon and the label in muted ink at semibold. Hover
// fills with the sidebar's own hover; the current row is a white card with a
// faint edge, in ink. On a touch screen (KG-18) the row is 44px and the label
// 15px.
const ROW =
  "group/row flex h-[34px] w-full touch:h-11 touch:gap-3 touch:text-[15px] items-center gap-2.5 rounded-[10px] px-2.5 text-left text-sm font-semibold text-muted-foreground transition-colors hover:bg-[var(--sidebar-hover)] hover:text-foreground active:bg-[var(--sidebar-hover)]";
const ROW_CURRENT =
  "bg-[var(--sidebar-current)] text-foreground shadow-[0_0_0_1px_var(--sidebar-edge)] hover:bg-[var(--sidebar-current)]";

// New note, the canvas's one filled control in the rail: an ink pill.
const NEW_NOTE =
  "mb-2 flex h-10 w-full items-center gap-2.5 rounded-full bg-primary px-3.5 text-left text-sm font-bold text-primary-foreground transition-colors hover:bg-primary/90 active:bg-primary/80 touch:h-11 touch:text-[15px]";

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
  if (item.id === "note") {
    return (
      <button type="button" className={NEW_NOTE} onClick={() => onAction(item.id)}>
        <Plus className="h-[18px] w-[18px] shrink-0" strokeWidth={2.4} aria-hidden />
        <span className="flex-1 truncate">{item.label}</span>
      </button>
    );
  }
  const content = (
    <>
      <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
      <span className="flex-1 truncate">{item.label}</span>
      {item.id === "meetings" ? <WaitingBadge /> : null}
      {item.id === "inbox" ? <InboxBadge /> : null}
    </>
  );
  if (item.kind === "link") {
    const current = isNavActive(pathname, item.href);
    return (
      <Link
        href={item.href}
        onClick={() => onNavigate?.()}
        aria-current={current ? "page" : undefined}
        className={cn(ROW, current && ROW_CURRENT)}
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
 * The sidebar's contents, the same docked and in a phone's side menu, where
 * New note, Chat, Home and Meetings are at the foot instead (KZ-2).
 *
 *   workspace switcher
 *   New note, Search, Chat, Home
 *   `pages`                      ← Favorites and the page tree mount here
 *   Settings, Invite members     ← inviting only for owners and admins
 *
 * `pages` is the seam for the page tree: whatever is passed renders between
 * the two groups, in the sidebar's scrolling area (components/pages/sidebar-pages.tsx).
 */
export function Sidebar({
  pages,
  meetings,
  onCollapse,
  onNavigate,
}: {
  pages?: React.ReactNode;
  /** The Meetings row with what opens under it (KG-33, components/meetings/sidebar-meetings.tsx). */
  meetings?: (row: React.ReactNode) => React.ReactNode;
  /** Collapse the docked sidebar. */
  onCollapse?: () => void;
  /** Called when a row leaves the sidebar (a phone's side menu closes on it). */
  onNavigate?: () => void;
}) {
  const { workspace, openSearch, openCapture, openChat, openSettings } = useFrame();
  // The person's role comes with the workspace; nothing is asked to learn it.
  const canInvite = canManageMembers(workspace.role);
  const nav = React.useMemo(
    () => buildSidebarNav(workspace.slug, { canInvite }),
    [workspace.slug, canInvite],
  );
  const sidebarHint = useShortcutHint("\\");
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);
  const [inboxOpen, setInboxOpen] = React.useState(false);

  const onAction = (id: NavItem["id"]) => {
    onNavigate?.();
    if (id === "note") openCapture();
    else if (id === "search") openSearch();
    else if (id === "chat") openChat();
    else if (id === "inbox") setInboxOpen((open) => !open);
    else if (id === "meeting") void createMeeting();
    else if (id === "settings") openSettings("account");
    else if (id === "invite") openSettings("members", { focusInvite: true });
  };

  return (
    <div className="sidebar-scope group/sidebar flex h-full min-h-0 w-full flex-col">
      {inboxOpen ? <InboxPanel onClose={() => setInboxOpen(false)} /> : null}
      <div className="flex h-12 shrink-0 items-center gap-0.5 px-2.5 touch:h-14">
        <WorkspaceSwitcher onNavigate={onNavigate} />
        {onCollapse ? (
          <Tooltip label="Close sidebar" shortcut={sidebarHint}>
            <button
              type="button"
              onClick={onCollapse}
              aria-label="Close sidebar"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 max-md:hidden transition-[opacity,background-color] hover:bg-hover hover:text-foreground focus-visible:opacity-100 active:bg-selected group-hover/sidebar:opacity-100"
            >
              <ChevronsLeft className="h-4 w-4" aria-hidden />
            </button>
          </Tooltip>
        ) : null}
      </div>
      <nav
        aria-label="Workspace"
        className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-[calc(env(safe-area-inset-bottom)+8px)] pt-1"
      >
        <ul className="space-y-0.5">
          {nav.top.map((item) => {
            const row = <Row item={item} onAction={onAction} onNavigate={onNavigate} />;
            return <li key={item.id} className={AT_THE_FOOT.has(item.id) ? "max-md:hidden" : undefined}>{item.id === "meetings" && meetings ? meetings(row) : row}</li>;
          })}
        </ul>
        {pages}
        <ul className="mt-5 space-y-0.5">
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
/** KC-9: the unread count on the Inbox row, in faint text. */
function InboxBadge() {
  const { workspace } = useFrame();
  const count = useInbox(workspace.id, "unread").data?.unreadCount ?? 0;
  if (!count) return null;
  return (
    <span className="ml-auto text-xs font-medium text-faint" aria-label={`${count} unread`}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

function WaitingBadge() {
  const { workspace } = useFrame();
  const count = useWaitingForNotesCount(workspace.id);
  if (!count) return null;
  return (
    <span
      className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--ink-mark)] px-1.5 text-[11px] font-bold text-foreground shadow-[inset_0_0_0_1px_var(--ink-mark-edge)]"
      aria-label={`${count} waiting for notes`}
    >
      {count}
    </span>
  );
}
