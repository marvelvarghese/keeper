"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, ChevronsLeft, Home, Inbox, Library, MessageCircle, Plus, Search, Settings, UserPlus, type LucideIcon } from "lucide-react";
import { useWaitingForNotesCount } from "@/components/meetings/use-meetings-week";
import { usePageActions } from "@/components/pages/use-pages";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { canManageMembers } from "@/lib/roles";
import { initials, presenceColour } from "@/lib/room-sync";
import { useShortcutHint } from "@/lib/use-shortcut-hint";
import { buildSidebarNav, isNavActive, type NavIcon, type NavItem } from "@/lib/nav";
import { useFrame } from "./frame-context";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { InboxPanel } from "./inbox-panel";
import { useInbox } from "@/lib/use-inbox";
import { useBeside } from "./beside";

const ICONS: Record<NavIcon, LucideIcon> = {
  search: Search,
  ask: MessageCircle,
  home: Home,
  inbox: Inbox,
  meetings: CalendarDays,
  pages: Library,
  settings: Settings,
  invite: UserPlus,
};

// A sidebar row, as the design canvas draws its rail (KP-12): 34px tall,
// 10px corners, an 18px icon and the label in muted ink at semibold. Hover
// fills with the sidebar's own hover; the current row is a white card with a
// faint edge, in ink. On a touch screen (KG-18) the row is 44px and the label
// 15px.
const ROW =
  "group/row flex h-[34px] w-full touch:h-11 touch:gap-3 touch:text-[15px] items-center gap-2.5 rounded-[10px] px-2.5 text-left text-sm md:text-[15px] font-semibold text-muted-foreground transition-colors hover:bg-[var(--sidebar-hover)] hover:text-foreground active:bg-[var(--sidebar-hover)]";
const ROW_CURRENT =
  "bg-[var(--sidebar-current)] text-foreground shadow-[0_0_0_1px_var(--sidebar-edge)] hover:bg-[var(--sidebar-current)]";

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
      <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
      <span className="flex-1 truncate">{item.label}</span>
      {item.id === "search" ? <SearchHint /> : null}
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

/** Home, Meetings and Ask, side by side (KL-3). On a phone they are at its foot (KZ-2). */
function Places({ items, onAction, onNavigate }: { items: readonly NavItem[]; onAction: (id: NavItem["id"]) => void; onNavigate: (() => void) | undefined }) {
  const pathname = usePathname() ?? "";
  const { workspace } = useFrame();
  const asking = useBeside().shown?.kind === "ask";
  const waiting = useWaitingForNotesCount(workspace.id);
  return (
    <ul className="my-1.5 grid grid-cols-3 gap-1 max-md:hidden" aria-label="Places">
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const current = item.kind === "link" ? isNavActive(pathname, item.href) : asking;
        const className = cn(
          "relative flex h-[54px] w-full flex-col items-center justify-center gap-1 rounded-[12px] text-[13px] font-semibold text-muted-foreground transition-colors hover:bg-[var(--sidebar-hover)] hover:text-foreground",
          current && ROW_CURRENT,
        );
        const inside = (
          <>
            <Icon className="h-5 w-5" aria-hidden />
            {item.label}
            {item.id === "meetings" && waiting > 0 ? (
              <>
                <span className="absolute right-[calc(50%-20px)] top-[7px] h-2.5 w-2.5 rounded-full border border-[var(--ink-mark-edge)] bg-[#e5cf52]" aria-hidden />
                <span className="sr-only">, {waiting} waiting for notes</span>
              </>
            ) : null}
          </>
        );
        return (
          <li key={item.id}>
            {item.kind === "link" ? (
              <Link href={item.href} onClick={() => onNavigate?.()} aria-current={current ? "page" : undefined} className={className}>
                {inside}
              </Link>
            ) : (
              <button type="button" aria-pressed={current} onClick={() => onAction(item.id)} className={className}>
                {inside}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The sidebar's contents, the same docked and in a phone's side menu, where
 * Home, Meetings and Ask are at the foot of the screen instead (KZ-2) and the
 * person and New page are rows.
 *
 *   workspace switcher
 *   Search · Home, Meetings, Ask · Inbox, All pages
 *   `pages`                      ← Favorites, the latest meetings and the page trees
 *   the person (Settings), New page
 *
 * `pages` is the seam for the page tree: whatever is passed renders between
 * the two, in the sidebar's scrolling area (components/pages/sidebar-pages.tsx).
 */
export function Sidebar({
  pages,
  onCollapse,
  onNavigate,
}: {
  pages?: React.ReactNode;
  /** Collapse the docked sidebar. */
  onCollapse?: () => void;
  /** Called when a row leaves the sidebar (a phone's side menu closes on it). */
  onNavigate?: () => void;
}) {
  const { workspace, user, openSearch, openChat, openSettings } = useFrame();
  const { shown, close } = useBeside();
  // The person's role comes with the workspace; nothing is asked to learn it.
  const canInvite = canManageMembers(workspace.role);
  const nav = React.useMemo(
    () => buildSidebarNav(workspace.slug, { canInvite }),
    [workspace.slug, canInvite],
  );
  const sidebarHint = useShortcutHint("\\");
  const actions = usePageActions(workspace.id, workspace.slug);
  const [inboxOpen, setInboxOpen] = React.useState(false);

  const onAction = (id: NavItem["id"]) => {
    onNavigate?.();
    if (id === "search") openSearch();
    else if (id === "ask") (shown?.kind === "ask" ? close : openChat)();
    else if (id === "inbox") setInboxOpen((open) => !open);
    else if (id === "settings") openSettings("account");
    else if (id === "invite") openSettings("members", { focusInvite: true });
  };
  const [search, ...rest] = nav.top;
  const name = user?.displayName?.trim() || user?.email || "You";

  return (
    <div className="sidebar-scope group/sidebar flex h-full min-h-0 w-full flex-col">
      {inboxOpen ? <InboxPanel onClose={() => setInboxOpen(false)} /> : null}
      {/* KL-6: under the macOS app's three buttons, to move the window by. */}
      <div className="window-strip h-9 shrink-0" data-tauri-drag-region aria-hidden />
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
        {search ? <Row item={search} onAction={onAction} onNavigate={onNavigate} /> : null}
        <Places items={nav.places} onAction={onAction} onNavigate={onNavigate} />
        <ul className="space-y-0.5">
          {rest.map((item) => (
            // A phone has All pages under its page trees.
            <li key={item.id} className={item.id === "pages" ? "max-md:hidden" : undefined}>
              <Row item={item} onAction={onAction} onNavigate={onNavigate} />
            </li>
          ))}
        </ul>
        {pages}
        <ul className="mt-5 space-y-0.5 md:hidden">
          {nav.bottom.map((item) => (
            <li key={item.id}>
              <Row item={item} onAction={onAction} onNavigate={onNavigate} />
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex shrink-0 items-center gap-1 px-2.5 pb-2.5 pt-1.5 max-md:hidden">
        <button
          type="button"
          onClick={() => onAction("settings")}
          aria-label={`Settings, ${name}`}
          title="Settings"
          className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-1.5 text-left text-[15px] font-semibold text-muted-foreground transition-colors hover:bg-[var(--sidebar-hover)] hover:text-foreground"
        >
          <span
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold leading-none text-white"
            style={{ backgroundColor: presenceColour(user?.id ?? "") }}
            aria-hidden
          >
            {initials(name)}
          </span>
          <span className="truncate">{name}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            void actions.create(null);
          }}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary pl-3 pr-3.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 active:bg-primary/80"
        >
          <Plus className="h-4 w-4" strokeWidth={2.4} aria-hidden />
          New page
        </button>
      </div>
    </div>
  );
}

/** The keys, where there is a keyboard. */
function SearchHint() {
  const hint = useShortcutHint("K");
  return <kbd className="text-[13px] font-medium text-faint max-md:hidden [@media(pointer:coarse)]:hidden">{hint}</kbd>;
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
