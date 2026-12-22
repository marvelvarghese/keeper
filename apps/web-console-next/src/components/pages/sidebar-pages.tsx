"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FileText, Library, Link2, MoreHorizontal, Pencil, Plus, Star, StarOff, Table2, Trash2 } from "lucide-react";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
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
import { pageIdFromPath, pagePath, workspacePagesPath } from "@/lib/routes";
import { useHeldOffline } from "@/components/app/use-offline-set";
import { CopyDesktopLinkItem } from "./copy-desktop-link";
import { TrashPopover } from "./trash-popover";
import {
  cachedChildren,
  cachedTreePages,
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
}

const Ctx = React.createContext<TreeCtx | null>(null);
const useTree = () => {
  const c = React.useContext(Ctx);
  if (!c) throw new Error("useTree outside SidebarPages");
  return c;
};

/**
 * The sidebar's pages: "Favorites" and "Shared" (when there are any; KS-8), "Pages" with the
 * page tree, and Trash. Mounted in the sidebar's `pages` slot, docked and in
 * the phone's drawer.
 */
export function SidebarPages({ onNavigate }: { onNavigate?: () => void }) {
  const { workspace, user } = useFrame();
  const orgId = workspace.id;
  const actions = usePageActions(orgId, workspace.slug);
  const held = useHeldOffline(orgId, user?.id);
  const favorites = useFavorites(orgId);
  // KS-8: pages shared with the member whose parent they cannot open.
  const shared = useSharedPages(orgId);
  const [drag, setDrag] = React.useState<DragState>({ dragging: null, over: null });
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const favoriteIds = React.useMemo(() => new Set((favorites.data ?? []).map((f) => f.page.id)), [favorites.data]);

  const ctx: TreeCtx = { orgId, slug: workspace.slug, onNavigate, drag, setDrag, renaming, setRenaming, actions, favoriteIds, held };

  const addTopLevel = async () => {
    const page = await actions.create(null);
    if (page) onNavigate?.();
  };

  return (
    <Ctx.Provider value={ctx}>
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
      <section className="mt-4" aria-label="Pages">
        <SectionLabel
          action={
            <span className="inline-flex items-center">
              <Tooltip label="Add a page">
                <button
                  type="button"
                  aria-label="Add a page"
                  onClick={() => void addTopLevel()}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted-foreground opacity-0 touch:h-8 touch:w-8 transition-opacity hover:bg-hover hover:text-foreground focus-visible:opacity-100 group-hover/label:opacity-100 [@media(pointer:coarse)]:opacity-100"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                </button>
              </Tooltip>
              {/* KR-7: "Empty page", then the workspace's templates. */}
              <NewPageChevron
                onEmpty={() => void addTopLevel()}
                onMade={onNavigate}
                label="Add a page from a template"
                className="h-5 w-4 opacity-0 touch:h-8 touch:w-6 transition-opacity focus-visible:opacity-100 group-hover/label:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100"
              />
            </span>
          }
        >
          Pages
        </SectionLabel>
        <div
          role="tree"
          aria-label="Pages"
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag((d) => ({ ...d, over: null }));
          }}
        >
          <Level parentId={null} depth={0} onAddFirst={() => void addTopLevel()} />
        </div>
        <AllPagesRow slug={workspace.slug} onNavigate={onNavigate} />
      </section>
      <div className="mt-2 space-y-px">
        <TrashPopover onNavigate={onNavigate} />
      </div>
    </Ctx.Provider>
  );
}

function SectionLabel({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="group/label flex h-[30px] items-center justify-between px-2.5 text-xs font-semibold text-muted-foreground touch:h-9">
      <span>{children}</span>
      {action}
    </div>
  );
}

/** One parent's children: loading, empty, the rows, and "Load more". */
function Level({ parentId, depth, onAddFirst }: { parentId: string | null; depth: number; onAddFirst?: () => void }) {
  const { orgId } = useTree();
  const { pages, loading, error, hasMore, loadingMore, loadMore } = useChildren(orgId, parentId);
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
    if (parentId === null) {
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
        No pages inside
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

function PageRow({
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
  const qc = useQueryClient();
  const pathname = usePathname() ?? "";
  const { expanded, toggle } = useExpanded(tree.orgId);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const isOpen = !favorite && expanded.has(page.id);
  const current = pageIdFromPath(pathname) === page.id;
  const renaming = tree.renaming === page.id && !favorite;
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
        tree.setRenaming(page.id);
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
          tree.setDrag({ dragging: page.id, over: null });
        },
        onDragEnd: () => tree.setDrag({ dragging: null, over: null }),
        onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
          const draggingId = tree.drag.dragging;
          if (!draggingId || draggingId === page.id) return;
          if (isCachedDescendant(qc, tree.orgId, draggingId, page.id)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const rect = e.currentTarget.getBoundingClientRect();
          const zone = dropZoneAt(e.clientY - rect.top, rect.height, isOpen && page.hasChildren);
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
          const dragged = cachedTreePages(qc, tree.orgId).find((p) => p.id === draggingId) ?? null;
          const intent = resolveDrop({
            draggedId: draggingId,
            dragged,
            target: page,
            zone,
            siblings: siblings ?? cachedChildren(qc, tree.orgId, page.parentId) ?? [],
            isDescendant: (a, b) => isCachedDescendant(qc, tree.orgId, a, b),
          });
          if (intent) void tree.actions.move(intent);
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
          "group/row relative flex h-[34px] items-center rounded-[10px] pr-1 text-sm touch:h-11 touch:text-[15px] font-semibold text-muted-foreground transition-colors hover:bg-hover hover:text-foreground",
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
  return (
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
          tree.setRenaming(page.id);
        }}>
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
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={() => void tree.actions.trash(page)}>
          <Trash2 aria-hidden />
          Move to trash
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** KG-23: under the tree, the way to every page at once. */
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
        "flex h-[34px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-sm font-semibold text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected touch:h-11 touch:gap-3 touch:text-[15px]",
        current && "bg-selected text-foreground shadow-[0_0_0_1px_var(--sidebar-edge)] hover:bg-selected",
      )}
    >
      <Library className="h-[18px] w-[18px] shrink-0" aria-hidden />
      <span className="truncate">All pages</span>
    </Link>
  );
}
