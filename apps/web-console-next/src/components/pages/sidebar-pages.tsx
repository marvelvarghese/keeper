"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronRight, FileText, FolderInput, Layers, Library, Link2, LogOut, MoreHorizontal, PanelRight, Pencil, Plus, Settings as SettingsIcon, Star, StarOff, Table2, Trash2, Users } from "lucide-react";
import type { PublicPage, PublicTeamspace } from "@saas/contracts/pages";
import { useBeside } from "@/components/app/beside";
import { useFrame } from "@/components/app/frame-context";
import { MoveToDialog, useCanMove } from "@/components/teamspaces/move-to-dialog";
import { TeamspaceDirectory } from "@/components/teamspaces/teamspace-directory";
import { TeamspaceIcon } from "@/components/teamspaces/teamspace-icon";
import { TeamspaceSettingsDialog } from "@/components/teamspaces/teamspace-settings";
import { useTeamspaceActions, useTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { MeetingsMovedLine, SidebarMeetings } from "@/components/meetings/sidebar-meetings";
import { useFiling } from "@/components/meetings/use-filing";
import { isUnfiled } from "@/lib/meetings/filing";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useSession } from "@/lib/session";
import { qk } from "@/lib/query-keys";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { dropZoneAt, pageTitle, resolveDrop, type DropZone } from "@/lib/page-tree";
import { WORKSPACE_SECTION, canAddPages, showWorkspaceSection, sidebarTeamspaces } from "@/lib/teamspaces";
import { pageIdFromPath, pagePath, workspacePagesPath } from "@/lib/routes";
import { useHeldOffline } from "@/components/app/use-offline-set";
import { CopyDesktopLinkItem } from "./copy-desktop-link";
import { TrashPopover } from "./trash-popover";
import {
  cachedChildren,
  isCachedDescendant,
  useChildren,
  useExpanded,
  useFavorites,
  usePageActions,
} from "./use-pages";
import { NewPageChevron } from "./new-page-menu";
import { useSharedPages } from "./use-sharing";

/** Indent per level of the tree, and the row's own left inset. */
const INDENT = 12;
const INSET = 8;

interface DragState {
  dragging: string | null;
  /** The page as its row has it: a record kept from before may say it is elsewhere. */
  page?: PublicPage;
  over: { id: string; zone: DropZone } | null;
}

interface TreeCtx {
  orgId: string;
  slug: string;
  onNavigate: (() => void) | undefined;
  drag: DragState;
  setDrag: React.Dispatch<React.SetStateAction<DragState>>;
  renaming: string | null;
  setRenaming: (id: string | null) => void;
  actions: ReturnType<typeof usePageActions>;
  favoriteIds: Set<string>;
  /** Offline (KN-4): whether a page is on this device; null while online. */
  held: ((pageId: string) => boolean) | null;
  /** The page being dragged. */
  dragged: () => PublicPage | null;
  /** A section's name, as its label says it. */
  sectionName: (teamspaceId: string | null) => string | undefined;
}

const Ctx = React.createContext<TreeCtx | null>(null);
export const useTree = () => {
  const c = React.useContext(Ctx);
  if (!c) throw new Error("useTree outside SidebarTree");
  return c;
};

/** Which list a row is in: a filed meeting has one in each, and only the one asked to is renamed (KG-33). */
export const RowScope = React.createContext<"pages" | "meetings">("pages");

/** What the rows of the sidebar share, around the whole of it: a meeting is dragged from Meetings into the tree and back (KG-33). */
export function SidebarTree({ onNavigate, children }: { onNavigate?: () => void; children: React.ReactNode }) {
  const { workspace, user } = useFrame();
  const orgId = workspace.id;
  const actions = usePageActions(orgId, workspace.slug);
  const held = useHeldOffline(orgId, user?.id);
  const favorites = useFavorites(orgId);
  const [drag, setDrag] = React.useState<DragState>({ dragging: null, over: null });
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const favoriteIds = React.useMemo(() => new Set((favorites.data ?? []).map((f) => f.page.id)), [favorites.data]);
  const teamspaces = useTeamspaces(orgId).data;
  const sectionName = (id: string | null) => (id === null ? WORKSPACE_SECTION : teamspaces?.find((t) => t.id === id)?.name);
  const dragged = () => (drag.dragging ? (drag.page ?? null) : null);
  return <Ctx.Provider value={{ orgId, slug: workspace.slug, onNavigate, drag, setDrag, renaming, setRenaming, actions, favoriteIds, held, dragged, sectionName }}>{children}</Ctx.Provider>;
}

/**
 * The sidebar's pages: "Favorites" and "Shared" (when there are any; KS-8), a page
 * tree for each teamspace they are in (KT-3), the workspace's own pages, and
 * All pages, Teamspaces and Trash. Mounted in the sidebar's `pages` slot, docked and in
 * the phone's drawer.
 */
export function SidebarPages({ onNavigate }: { onNavigate?: () => void }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const favorites = useFavorites(orgId);
  // KS-8: pages shared with the member whose parent they cannot open.
  const shared = useSharedPages(orgId);
  // KT-3: the member's teamspaces, the directory, and one teamspace's settings.
  const teamspaces = useTeamspaces(orgId);
  const sections = React.useMemo(() => sidebarTeamspaces(teamspaces.data), [teamspaces.data]);
  const own = useChildren(orgId, null);
  const [directoryOpen, setDirectoryOpen] = React.useState(false);
  const [settings, setSettings] = React.useState<{ id: string; members: boolean } | null>(null);

  return (
    <>
      {favorites.data && favorites.data.length > 0 ? (
        <section className="mt-4" aria-label="Favorites">
          <SectionLabel>Favorites</SectionLabel>
          <ul className="space-y-px">
            {favorites.data.map((f) => (
              <li key={f.page.id}>
                <PageRow page={f.page} depth={0} favorite />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {shared.data && shared.data.length > 0 ? (
        <section className="mt-4" aria-label="Shared">
          <SectionLabel>Shared</SectionLabel>
          <ul className="space-y-px">
            {shared.data.map((page) => (
              <li key={page.id}>
                {/* A flat link, as a favourite is: no tree, no dragging out of a parent they cannot open. */}
                <PageRow page={page} depth={0} favorite />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <SidebarMeetings />
      {/* KT-3: one section per teamspace the member is in, then the workspace's own pages. */}
      {sections.map((t) => (
        <TeamspaceSection key={t.id} teamspace={t} onSettings={() => setSettings({ id: t.id, members: false })} onMembers={() => setSettings({ id: t.id, members: true })} />
      ))}
      {showWorkspaceSection(sections.length, own.pages) ? (
        <TreeSection label={sections.length > 0 ? WORKSPACE_SECTION : "Pages"} teamspaceId={null} canAdd />
      ) : null}
      <MeetingsMovedLine />
      <div className="mt-2 space-y-px">
        <AllPagesRow slug={workspace.slug} onNavigate={onNavigate} />
        <button
          type="button"
          onClick={() => setDirectoryOpen(true)}
          className="flex h-[34px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-sm font-semibold text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected touch:h-11 touch:gap-3 touch:text-[15px] md:text-[15px]"
        >
          <Layers className="h-[18px] w-[18px] shrink-0" aria-hidden />
          <span className="truncate">Teamspaces</span>
        </button>
        <TrashPopover onNavigate={onNavigate} />
      </div>
      <TeamspaceDirectory open={directoryOpen} onOpenChange={setDirectoryOpen} />
      <TeamspaceSettingsDialog
        teamspace={sections.find((t) => t.id === settings?.id) ?? null}
        focusMembers={settings?.members === true}
        onClose={() => setSettings(null)}
      />
    </>
  );
}

/** Shown while the label is pointed at or focused; always on a touch screen. */
const LABEL_ACTION =
  "inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-hover hover:text-foreground focus-visible:opacity-100 group-hover/label:opacity-100 data-[state=open]:opacity-100 touch:h-8 touch:w-8 [@media(pointer:coarse)]:opacity-100";

/** One section: its label with +, and the tree of its pages. `teamspaceId` null is the workspace's own. */
function TreeSection({
  label,
  icon,
  teamspaceId,
  canAdd,
  menu,
}: {
  label: string;
  icon?: React.ReactNode;
  teamspaceId: string | null;
  /** The member may put a page at its top. */
  canAdd: boolean;
  menu?: React.ReactNode;
}) {
  const { actions, onNavigate, drag, setDrag, dragged } = useTree();
  const filing = useFiling();
  const add = async () => {
    const page = await actions.create(null, { teamspaceId });
    if (page) onNavigate?.();
  };
  // Dropping a page on the label puts it last in the section, so an empty one takes pages too.
  const key = `section:${teamspaceId ?? ""}`;
  const over = drag.over?.id === key;
  const drop = canAdd
    ? {
        onDragOver: (e: React.DragEvent) => {
          if (!drag.dragging) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (!over) setDrag((d) => ({ ...d, over: { id: key, zone: "inside" } }));
        },
        onDragLeave: () => setDrag((d) => (d.over?.id === key ? { ...d, over: null } : d)),
        onDrop: (e: React.DragEvent) => {
          e.preventDefault();
          const page = dragged();
          setDrag({ dragging: null, over: null });
          if (page) filing.drop(page, { id: page.id, parentId: null, teamspaceId }, label);
        },
      }
    : {};
  return (
    <section className="mt-4" aria-label={label}>
      <div {...drop} className={cn("rounded-[10px]", over && "bg-primary/15")}>
        <SectionLabel
          action={
            <span className="inline-flex shrink-0 items-center">
              {menu}
              {canAdd ? (
                <>
                  <Tooltip label="Add a page">
                    <button type="button" aria-label={teamspaceId ? `Add a page to ${label}` : "Add a page"} onClick={() => void add()} className={LABEL_ACTION}>
                      <Plus className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </Tooltip>
                  {/* KR-7: "Empty page", then the workspace's templates; a template's page is made in the workspace's own section. */}
                  {teamspaceId === null ? (
                    <NewPageChevron onEmpty={() => void add()} onMade={onNavigate} label="Add a page from a template" className={cn(LABEL_ACTION, "w-4 touch:w-6")} />
                  ) : null}
                </>
              ) : null}
            </span>
          }
        >
          {icon}
          <span className="truncate" title={label}>
            {label}
          </span>
        </SectionLabel>
      </div>
      <div
        role="tree"
        aria-label={label}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag((d) => ({ ...d, over: null }));
        }}
      >
        <Level parentId={null} teamspaceId={teamspaceId} depth={0} {...(canAdd ? { onAddFirst: () => void add() } : {})} />
      </div>
    </section>
  );
}

/** KT-3: a teamspace's section, with its menu: Settings, Members, Leave. */
function TeamspaceSection({ teamspace: t, onSettings, onMembers }: { teamspace: PublicTeamspace; onSettings: () => void; onMembers: () => void }) {
  const { workspace, user } = useFrame();
  const teamspaces = useTeamspaceActions(workspace.id);
  const [leaving, setLeaving] = React.useState(false);
  return (
    <>
      <TreeSection
        label={t.name}
        icon={t.icon ? <TeamspaceIcon icon={t.icon} className="text-[13px]" /> : null}
        teamspaceId={t.id}
        canAdd={canAddPages(t)}
        menu={
          <DropdownMenu>
            <Tooltip label="More">
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={`More for ${t.name}`} className={LABEL_ACTION}>
                  <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
                </button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="start" side="right">
              <DropdownMenuItem onSelect={onSettings}>
                <SettingsIcon aria-hidden />
                Settings
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onMembers}>
                <Users aria-hidden />
                Members
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setLeaving(true)}>
                <LogOut aria-hidden />
                Leave
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={`Leave ${t.name}?`}
        description={t.access === "open" ? "It leaves your sidebar. You can join again." : "You lose access to its pages. An owner can add you again."}
        confirmLabel="Leave"
        onConfirm={async () => {
          if (user) await teamspaces.removeMember(t.id, user.id, true);
        }}
      />
    </>
  );
}

function SectionLabel({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="group/label flex h-[30px] items-center justify-between px-2.5 text-xs font-semibold text-muted-foreground touch:h-9 md:text-[13px]">
      <span className="flex min-w-0 items-center gap-1.5">{children}</span>
      {action}
    </div>
  );
}

/** One parent's children: loading, empty, the rows, and "Load more". */
function Level({
  parentId,
  teamspaceId = null,
  depth,
  onAddFirst,
}: {
  parentId: string | null;
  /** At the top level, whose (KT-3). */
  teamspaceId?: string | null;
  depth: number;
  /** Absent at the top level: the member may not add pages there. */
  onAddFirst?: () => void;
}) {
  const { orgId } = useTree();
  const { pages, loading, error, hasMore, loadingMore, loadMore } = useChildren(orgId, parentId, { teamspaceId });
  const pad = { paddingLeft: INSET + depth * INDENT + (parentId ? 22 : 0) };

  if (loading) {
    return (
      <div role="group" aria-busy className="space-y-px">
        {(parentId ? [72] : [96, 72, 112]).map((w) => (
          <div key={w} className="flex h-[30px] items-center gap-2" style={{ paddingLeft: INSET + depth * INDENT }}>
            <Skeleton className="h-[18px] w-[18px]" />
            <Skeleton className="h-3" style={{ width: w }} />
          </div>
        ))}
      </div>
    );
  }
  if (error) {
    return (
      <p className="flex h-[30px] items-center text-sm text-faint" style={pad}>
        Couldn&apos;t load pages
      </p>
    );
  }
  if (pages && pages.length === 0) {
    if (parentId === null && onAddFirst) {
      return (
        <button
          type="button"
          onClick={onAddFirst}
          className="flex h-[34px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-sm font-semibold text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected touch:h-11"
        >
          <Plus className="h-[18px] w-[18px]" aria-hidden />
          Add a page
        </button>
      );
    }
    return (
      <p role="group" className="flex h-[30px] items-center text-sm text-faint" style={pad}>
        {parentId === null ? "No pages yet" : "No pages inside"}
      </p>
    );
  }
  return (
    <ul role="group" className="space-y-px">
      {(pages ?? []).map((page) => (
        <li key={page.id} role="none">
          <PageRow page={page} depth={depth} siblings={pages ?? []} />
        </li>
      ))}
      {hasMore ? (
        <li role="none">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="flex h-[30px] w-full items-center rounded-sm text-left text-sm text-muted-foreground hover:bg-hover"
            style={pad}
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/** Move focus to the visible row before or after `from`, or to a given page. */
function focusRow(from: HTMLElement, where: "prev" | "next" | { id: string }) {
  const tree = from.closest('[role="tree"]');
  if (!tree) return;
  const rows = [...tree.querySelectorAll<HTMLElement>("[data-tree-link]")];
  if (typeof where === "object") {
    rows.find((r) => r.dataset.id === where.id)?.focus();
    return;
  }
  const i = rows.indexOf(from);
  rows[where === "next" ? i + 1 : i - 1]?.focus();
}

function PageIcon({ icon, className }: { icon: string | null; className?: string }) {
  return icon ? (
    <span className={cn("text-[15px] leading-none", className)} aria-hidden>
      {icon}
    </span>
  ) : (
    <FileText className={cn("h-[18px] w-[18px] text-faint", className)} aria-hidden />
  );
}

export function PageRow({
  page,
  depth,
  siblings,
  favorite = false,
}: {
  page: PublicPage;
  depth: number;
  siblings?: readonly PublicPage[];
  favorite?: boolean;
}) {
  const tree = useTree();
  const scope = React.useContext(RowScope);
  const renameKey = `${scope}:${page.id}`;
  // A meeting at the top of Meetings has no neighbours to be put between.
  const loose = scope === "meetings" && depth === 0;
  const filing = useFiling();
  const qc = useQueryClient();
  const pathname = usePathname() ?? "";
  const { expanded, toggle } = useExpanded(tree.orgId);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const isOpen = !favorite && expanded.has(page.id);
  const current = pageIdFromPath(pathname) === page.id;
  const renaming = tree.renaming === renameKey && !favorite;
  const over = !favorite && tree.drag.over?.id === page.id ? tree.drag.over.zone : null;
  const dragging = tree.drag.dragging === page.id;
  const href = pagePath(tree.slug, page.id);
  const canExpand = !favorite && (page.hasChildren || isOpen);

  const addChild = async () => {
    const child = await tree.actions.create(page.id);
    if (child) tree.onNavigate?.();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLAnchorElement>) => {
    const el = e.currentTarget;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusRow(el, "next");
        break;
      case "ArrowUp":
        e.preventDefault();
        focusRow(el, "prev");
        break;
      case "ArrowRight":
        if (favorite) break;
        e.preventDefault();
        if (page.hasChildren && !isOpen) toggle(page.id, true);
        else if (isOpen) focusRow(el, "next");
        break;
      case "ArrowLeft":
        if (favorite) break;
        e.preventDefault();
        if (isOpen) toggle(page.id, false);
        else if (page.parentId) focusRow(el, { id: page.parentId });
        break;
      case "F2":
        if (favorite) break;
        e.preventDefault();
        tree.setRenaming(renameKey);
        break;
    }
  };

  // --- drag and drop (tree rows only) ---
  const dnd = favorite
    ? {}
    : {
        draggable: !renaming,
        onDragStart: (e: React.DragEvent) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("application/x-keeper-page", page.id);
          tree.setDrag({ dragging: page.id, page, over: null });
        },
        onDragEnd: () => tree.setDrag({ dragging: null, over: null }),
        onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
          const draggingId = tree.drag.dragging;
          if (!draggingId || draggingId === page.id) return;
          if (isCachedDescendant(qc, tree.orgId, draggingId, page.id)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const rect = e.currentTarget.getBoundingClientRect();
          const zone = loose ? "inside" : dropZoneAt(e.clientY - rect.top, rect.height, isOpen && page.hasChildren);
          if (tree.drag.over?.id !== page.id || tree.drag.over.zone !== zone) {
            tree.setDrag((d) => ({ ...d, over: { id: page.id, zone } }));
          }
        },
        onDrop: (e: React.DragEvent) => {
          e.preventDefault();
          const draggingId = tree.drag.dragging;
          const zone = tree.drag.over?.id === page.id ? tree.drag.over.zone : null;
          tree.setDrag({ dragging: null, over: null });
          if (!draggingId || !zone) return;
          const dragged = tree.dragged();
          const intent = resolveDrop({
            draggedId: draggingId,
            dragged,
            target: page,
            zone,
            siblings: siblings ?? cachedChildren(qc, tree.orgId, page.parentId, page.teamspaceId ?? null) ?? [],
            isDescendant: (a, b) => isCachedDescendant(qc, tree.orgId, a, b),
          });
          if (!intent || !dragged) return;
          const into = intent.parentId ? `“${filing.nameOf(intent.parentId)}”` : (tree.sectionName(page.teamspaceId ?? null) ?? "the teamspace");
          filing.drop(dragged, intent, into);
        },
      };

  const indent = INSET + depth * INDENT;

  return (
    <div
      role={favorite ? undefined : "treeitem"}
      aria-level={favorite ? undefined : depth + 1}
      aria-expanded={canExpand ? isOpen : undefined}
      aria-selected={favorite ? undefined : current}
      className="relative"
    >
      <div
        {...dnd}
        className={cn(
          "group/row relative flex h-[34px] items-center rounded-[10px] pr-1 text-sm md:text-[15px] touch:h-11 touch:text-[15px] font-semibold text-muted-foreground transition-colors hover:bg-hover hover:text-foreground",
          current && "bg-selected text-foreground shadow-[0_0_0_1px_var(--sidebar-edge)] hover:bg-selected",
          (menuOpen || renaming) && "bg-hover",
          over === "inside" && "bg-primary/15 hover:bg-primary/15",
          dragging && "opacity-50",
        )}
        style={{ paddingLeft: indent }}
      >
        {/* The icon slot: the page's icon, or the chevron when it has
            children (on hover, and always while expanded). */}
        <span className="relative mr-1.5 flex h-[22px] w-[22px] shrink-0 touch:mr-2 touch:h-8 touch:w-8 items-center justify-center">
          <span
            className={cn(
              "flex",
              canExpand && (isOpen ? "invisible" : "group-hover/row:invisible [@media(pointer:coarse)]:invisible"),
            )}
          >
            <PageIcon icon={page.icon} />
          </span>
          {canExpand ? (
            <button
              type="button"
              tabIndex={-1}
              aria-label={isOpen ? "Collapse" : "Expand"}
              onClick={() => toggle(page.id)}
              className={cn(
                "absolute inset-0 z-10 flex items-center justify-center rounded-sm text-faint hover:bg-selected hover:text-foreground",
                isOpen ? "visible" : "invisible group-hover/row:visible [@media(pointer:coarse)]:visible",
              )}
            >
              <ChevronRight className={cn("h-4 w-4 transition-transform", isOpen && "rotate-90")} aria-hidden />
            </button>
          ) : null}
        </span>
        {renaming ? (
          <RenameField page={page} onDone={() => tree.setRenaming(null)} />
        ) : (
          <Link
            href={href}
            data-tree-link
            data-id={page.id}
            aria-current={current ? "page" : undefined}
            onClick={() => tree.onNavigate?.()}
            onKeyDown={onKeyDown}
            className={cn(
              "min-w-0 flex-1 truncate rounded-sm outline-offset-0",
              // Faint: empty title, or offline and not on this device (KN-4).
              (!page.title.trim() || (tree.held && !tree.held(page.id))) && "text-faint",
            )}
            // The whole row opens the page: the link stretches over it.
            draggable={false}
          >
            <span className="absolute inset-0" aria-hidden />
            <span className="relative">{pageTitle(page)}</span>
          </Link>
        )}
        <div
          className={cn(
            // No hover on a touch screen: the actions stay in view there.
            "relative ml-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 [@media(pointer:coarse)]:opacity-100",
            menuOpen && "opacity-100",
            renaming && "hidden",
          )}
        >
          {current ? null : <BesideButton page={page} />}
          <RowMenu page={page} open={menuOpen} onOpenChange={setMenuOpen} favoriteRow={favorite} />
          {favorite ? null : (
            <Tooltip label="Add a page inside">
              <button
                type="button"
                aria-label="Add a page inside"
                onClick={() => void addChild()}
                className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-selected hover:text-foreground touch:h-9 touch:w-9"
              >
                <Plus className="h-4 w-4" aria-hidden />
              </button>
            </Tooltip>
          )}
        </div>
        {over === "before" || over === "after" ? (
          <span
            aria-hidden
            className={cn("pointer-events-none absolute right-1 h-[2px] rounded-full bg-primary", over === "before" ? "-top-px" : "-bottom-px")}
            style={{ left: indent }}
          />
        ) : null}
      </div>
      {isOpen ? <Level parentId={page.id} depth={depth + 1} /> : null}
    </div>
  );
}

/** KL-3: to the second card in one press. With a finger it is in the row's menu. */
function BesideButton({ page }: { page: PublicPage }) {
  const { openPage } = useBeside();
  const { onNavigate } = useTree();
  return (
    <Tooltip label="Open beside">
      <button
        type="button"
        aria-label={`Open ${pageTitle(page)} beside`}
        onClick={() => {
          openPage(page.id);
          onNavigate?.();
        }}
        className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-selected hover:text-foreground max-md:hidden [@media(pointer:coarse)]:hidden"
      >
        <PanelRight className="h-4 w-4" aria-hidden />
      </button>
    </Tooltip>
  );
}

function RenameField({ page, onDone }: { page: PublicPage; onDone: () => void }) {
  const { actions } = useTree();
  const [value, setValue] = React.useState(page.title);
  const done = React.useRef(false);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    const next = value.trim();
    if (next !== page.title) void actions.update(page.id, { title: next });
    onDone();
  };
  return (
    <input
      autoFocus
      aria-label="Page title"
      value={value}
      placeholder="Untitled"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          done.current = true;
          onDone();
        }
      }}
      className="h-6 min-w-0 flex-1 rounded-sm border border-primary bg-background px-1.5 text-sm text-foreground outline-none ring-2 ring-ring/35"
    />
  );
}

function RowMenu({
  page,
  open,
  onOpenChange,
  favoriteRow,
}: {
  page: PublicPage;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  favoriteRow: boolean;
}) {
  const tree = useTree();
  const { toast } = useToast();
  const { client } = useSession();
  const { workspace } = useFrame();
  const { canOpen: canOpenBeside, openPage: openBeside } = useBeside();
  const pathname = usePathname() ?? "";
  const qc = useQueryClient();
  const router = useRouter();
  const isFavorite = tree.favoriteIds.has(page.id);
  // KD-5: a database inside this page, opened on its table.
  const newDatabase = async () => {
    try {
      const { page: created } = await client.databases.create(workspace.id, { parentId: page.id });
      void qc.invalidateQueries({ queryKey: qk.pages(workspace.id) });
      router.push(pagePath(tree.slug, created.id));
      tree.onNavigate?.();
    } catch {
      toast("Couldn't make a database");
    }
  };
  // Rename puts a field in the row: the menu must not take focus back to its
  // trigger when it closes.
  const renaming = React.useRef(false);
  const scope = React.useContext(RowScope);
  const filing = useFiling();
  // KT-3, KG-33: under another page, or to the top of a section.
  const canMove = useCanMove(page, !favoriteRow);
  // Asked of the caches when the menu opens.
  const filedMeeting = open && canMove && !isUnfiled(page) && filing.isMeeting(page);
  const [moveOpen, setMoveOpen] = React.useState(false);
  return (
    <>
    <MoveToDialog page={page} open={moveOpen} onOpenChange={setMoveOpen} />
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <Tooltip label="More">
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`More for ${pageTitle(page)}`}
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-selected hover:text-foreground data-[state=open]:bg-selected touch:h-9 touch:w-9"
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="start" side="right" onCloseAutoFocus={(e) => {
          if (!renaming.current) return;
          // The field mounts once the menu has let go of focus.
          e.preventDefault();
          renaming.current = false;
          tree.setRenaming(`${scope}:${page.id}`);
        }}>
        {canOpenBeside() && pageIdFromPath(pathname) !== page.id ? (
          <DropdownMenuItem
            onSelect={() => {
              openBeside(page.id);
              tree.onNavigate?.();
            }}
          >
            <PanelRight aria-hidden />
            Open beside
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => void tree.actions.setFavorite(page, !isFavorite)}>
          {isFavorite ? <StarOff aria-hidden /> : <Star aria-hidden />}
          {isFavorite ? "Remove from favorites" : "Add to favorites"}
        </DropdownMenuItem>
        {favoriteRow ? null : (
          <DropdownMenuItem
            onSelect={() => {
              renaming.current = true;
            }}
          >
            <Pencil aria-hidden />
            Rename
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => {
            void navigator.clipboard
              ?.writeText(`${window.location.origin}${pagePath(tree.slug, page.id)}`)
              .then(() => toast("Link copied"))
              .catch(() => toast("Couldn't copy the link"));
          }}
        >
          <Link2 aria-hidden />
          Copy link
        </DropdownMenuItem>
        <CopyDesktopLinkItem path={pagePath(tree.slug, page.id)} />
        {favoriteRow || page.kind !== "page" ? null : (
          <DropdownMenuItem onSelect={() => void newDatabase()}>
            <Table2 aria-hidden />
            New database inside
          </DropdownMenuItem>
        )}
        {canMove ? (
          <DropdownMenuItem onSelect={() => setMoveOpen(true)}>
            <FolderInput aria-hidden />
            Move to
          </DropdownMenuItem>
        ) : null}
        {filedMeeting ? (
          <DropdownMenuItem onSelect={() => void filing.toMeetings(page)}>
            <CalendarDays aria-hidden />
            Move to Meetings
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={() => void tree.actions.trash(page)}>
          <Trash2 aria-hidden />
          Move to trash
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    </>
  );
}

/** KG-23: under the trees, the way to every page at once. On a wide screen it is above them (KL-3). */
function AllPagesRow({ slug, onNavigate }: { slug: string; onNavigate?: (() => void) | undefined }) {
  const pathname = usePathname() ?? "";
  const href = workspacePagesPath(slug);
  const current = pathname.replace(/\/+$/, "") === href;
  return (
    <Link
      href={href}
      onClick={() => onNavigate?.()}
      aria-current={current ? "page" : undefined}
      className={cn(
        "flex h-[34px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-sm font-semibold text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected touch:h-11 touch:gap-3 touch:text-[15px] md:hidden",
        current && "bg-selected text-foreground shadow-[0_0_0_1px_var(--sidebar-edge)] hover:bg-selected",
      )}
    >
      <Library className="h-[18px] w-[18px] shrink-0" aria-hidden />
      <span className="truncate">All pages</span>
    </Link>
  );
}
