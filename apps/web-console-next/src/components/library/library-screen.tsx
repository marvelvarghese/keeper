"use client";

import * as React from "react";
import Link from "next/link";
import { useInfiniteQuery, useQuery, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, AudioLines, Check, FileText, FolderInput, ListChecks, PanelRight, Plus, Star, Trash2 } from "lucide-react";
import type { LibrarySort, PublicLibraryPage } from "@saas/contracts/pages";
import type { LibraryPageResult } from "@saas/sdk";
import { useBeside } from "@/components/app/beside";
import { useFrame } from "@/components/app/frame-context";
import { MovePagesDialog } from "@/components/pages/move-pages-dialog";
import { TrashPopover } from "@/components/pages/trash-popover";
import { useFavorites, usePageActions } from "@/components/pages/use-pages";
import { MoreGlyph } from "@/components/phone/more-glyph";
import { usePhone } from "@/components/phone/use-phone";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  LIBRARY_FILTERS,
  allShownSelected,
  filterLibrary,
  isServerOrder,
  orderAfter,
  orderRows,
  ownerName,
  selectionLabel,
  toggleAllShown,
  toggleSelected,
  trashedLabel,
  type LibraryColumn,
  type LibraryFilter,
  type LibraryOrder,
} from "@/lib/library";
import { pageTitle } from "@/lib/page-tree";
import { qk } from "@/lib/query-keys";
import { formatAgo } from "@/lib/relative-time";
import { pagePath } from "@/lib/routes";
import { useMembers } from "@/lib/use-members";
import { useSession } from "@/lib/session";
import { NewPageChevron } from "@/components/pages/new-page-menu";
import { PhoneList } from "./phone-list";

/**
 * All pages (KG-23): every page the member can open in one table — filter by
 * kind, by "created by me", by title and by top-level section; sort by any
 * column (KL-4); select rows to add to favorites, move into a page or move to
 * the trash, with Undo.
 */

// The selection bar's buttons on its dark ink, as the canvas draws them.
/** How many more answers of the server an order of our own asks for by itself. */
const FILL_PAGES = 20;
const BAR_BUTTON = "h-9 rounded-[10px] bg-[#34324f] px-3.5 font-semibold text-white hover:bg-[#3f3d5c] hover:text-white";
export function LibraryScreen() {
  const { workspace, user, topbar } = useFrame();
  const orgId = workspace.id;
  const { client } = useSession();
  const actions = usePageActions(orgId, workspace.slug);
  const { toast } = useToast();
  const members = useMembers(orgId);
  // KZ-4: a phone has a list in place of the table, and selects only when asked to.
  const phone = usePhone();
  const [selecting, setSelecting] = React.useState(false);
  const favorites = useFavorites(orgId);
  const favoriteIds = React.useMemo(() => new Set((favorites.data ?? []).map((f) => f.page.id)), [favorites.data]);

  const [order, setOrder] = React.useState<LibraryOrder>({ column: "edited", dir: "down" });
  const sort: LibrarySort = order.column === "title" ? "title" : "edited";
  const [moving, setMoving] = React.useState(false);
  const [filter, setFilter] = React.useState<LibraryFilter>("all");
  const [section, setSection] = React.useState<string>("all");
  const [text, setText] = React.useState("");
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  // Rows just moved to the trash: gone from the table at once, back on Undo.
  const [hidden, setHidden] = React.useState<Set<string>>(() => new Set());

  const mine = filter === "mine";
  const q = useInfiniteQuery<LibraryPageResult, Error, InfiniteData<LibraryPageResult, string | undefined>, QueryKey, string | undefined>({
    queryKey: qk.library(orgId, sort, mine, section),
    queryFn: ({ pageParam }) =>
      client.pages.library(orgId, {
        sort,
        mine,
        ...(section !== "all" ? { root: section } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const meetings = useQuery({
    queryKey: [...qk.meetings(orgId), "library"],
    queryFn: () => client.meetings.list(orgId, { limit: 100 }),
  });
  const meetingPageIds = React.useMemo(
    () => new Set((meetings.data?.meetings ?? []).map((m) => m.pageId)),
    [meetings.data],
  );
  const rows = React.useMemo(
    () => (q.data?.pages ?? []).flatMap((p) => p.pages).filter((p) => !hidden.has(p.id)),
    [q.data, hidden],
  );
  const ownerOf = React.useCallback((p: PublicLibraryPage) => ownerName(p.createdBy, members.data ?? [], user?.id ?? null), [members.data, user?.id]);
  const shown = React.useMemo(
    () => orderRows(filterLibrary(rows, { filter: mine ? "all" : filter, text, meetingPageIds }), order, ownerOf),
    [rows, filter, mine, text, meetingPageIds, order, ownerOf],
  );
  // KL-4: an order the server does not send is right only with every row here,
  // and words typed are looked for in every row: so the rest is asked for.
  const answers = q.data?.pages.length ?? 0;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = q;
  const wantsAll = !isServerOrder(order) || text.trim() !== "";
  React.useEffect(() => {
    if (wantsAll && hasNextPage && !isFetchingNextPage && !isFetchNextPageError && answers < FILL_PAGES) void fetchNextPage();
  }, [wantsAll, hasNextPage, isFetchingNextPage, isFetchNextPageError, answers, fetchNextPage]);
  const sections = React.useMemo(() => {
    const seen = new Map<string, string>();
    rows.forEach((r) => seen.set(r.root.id, r.root.title));
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);

  const shownIds = shown.map((r) => r.id);
  const chosen = rows.filter((r) => selected.has(r.id));

  const trashPages = async (pages: PublicLibraryPage[]) => {
    setHidden((h) => new Set([...h, ...pages.map((p) => p.id)]));
    const results = await Promise.all(pages.map((p) => actions.trash(p)));
    const moved = pages.filter((_, i) => results[i]);
    const kept = pages.filter((_, i) => !results[i]).map((p) => p.id);
    if (kept.length) setHidden((h) => new Set([...h].filter((id) => !kept.includes(id))));
    if (moved.length === 0) return;
    toast(trashedLabel(moved.length), {
      action: {
        label: "Undo",
        onSelect: () => {
          setHidden((h) => new Set([...h].filter((id) => !moved.some((p) => p.id === id))));
          // The list is asked again once the server has each of them back (settleApplied).
          void Promise.all(moved.map((p) => actions.restore(p)));
        },
      },
    });
  };
  const trashSelected = () => {
    setSelected(new Set());
    setSelecting(false);
    return trashPages(chosen);
  };
  const favoriteSelected = async () => {
    const pages = chosen;
    setSelected(new Set());
    setSelecting(false);
    await Promise.all(pages.map((p) => actions.setFavorite(p, true)));
    toast(pages.length === 1 ? "Added to favorites" : `Added ${pages.length} pages to favorites`);
  };
  const moveSelected = async (into: { id: string; title: string }) => {
    const pages = chosen;
    setMoving(false);
    setSelected(new Set());
    setSelecting(false);
    // One after another: each goes to the end of the same list of pages.
    const moved: PublicLibraryPage[] = [];
    for (const page of pages) if (await actions.move({ id: page.id, parentId: into.id }, page)) moved.push(page);
    if (moved.length === 0) return;
    toast(`Moved ${moved.length === 1 ? "1 page" : `${moved.length} pages`} into ${into.title}`, {
      action: {
        label: "Undo",
        onSelect: () => {
          void (async () => {
            for (const p of moved) await actions.move({ id: p.id, parentId: p.parentId, ...(p.parentId === null ? { teamspaceId: p.teamspaceId ?? null } : {}) });
          })();
        },
      },
    });
  };
  const sortBy = (column: LibraryColumn) => setOrder((o) => orderAfter(o, column));

  return (
    <>
    {topbar.actions && !phone ? createPortal(<TrashPopover inBar />, topbar.actions) : null}
    {/* KZ-20: on a phone what narrows and orders the list is behind one button. */}
    {topbar.actions && phone
      ? createPortal(
          <PhoneListMenu
            sort={sort}
            onSort={(to) => setOrder(to === "title" ? { column: "title", dir: "up" } : { column: "edited", dir: "down" })}
            sections={sections}
            section={section}
            onSection={setSection}
            selecting={selecting}
            onSelecting={() => {
              setSelected(new Set());
              setSelecting((on) => !on);
            }}
          />,
          topbar.actions,
        )
      : null}
    <MovePagesDialog pages={chosen} open={moving} onOpenChange={setMoving} onMove={(into) => void moveSelected(into)} />
    <div className="phone-page mx-auto w-full max-w-[1100px] px-6 pb-24 pt-8 md:px-12 md:pt-11">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="text-base text-muted-foreground max-md:hidden">Everything you can open in {workspace.name}</p>
          <h1 className="phone-title text-[38px] font-bold leading-[1.04] tracking-[-0.025em] sm:text-[50px]">All pages</h1>
        </div>
        <div className="flex items-center gap-1 max-md:hidden">
          <Button className="h-11 rounded-full px-5 text-[15px] font-bold" onClick={() => void actions.create(null)}>
            <Plus className="h-[18px] w-[18px]" strokeWidth={2.4} aria-hidden />
            New page
          </Button>
          {/* KR-7: "Empty page", then the workspace's templates. */}
          <NewPageChevron onEmpty={() => void actions.create(null)} className="h-11 w-8 rounded-full" />
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-x-3.5 gap-y-2.5 max-md:mt-4">
        <input
          aria-label="Filter by title"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Filter by title"
          className="h-11 w-full max-w-[320px] flex-[1_1_220px] rounded-xl max-md:hidden border-[1.5px] border-input bg-transparent px-3.5 text-[15px] text-foreground outline-none placeholder:text-faint focus:border-primary focus:ring-2 focus:ring-ring/35"
        />
        <div role="radiogroup" aria-label="Show" className="phone-chips flex flex-wrap gap-0.5 rounded-xl bg-selected p-1">
          {LIBRARY_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={cn(
                "h-9 rounded-[9px] px-3 text-sm font-semibold transition-colors",
                filter === f.id
                  ? "bg-background text-foreground shadow-[0_1px_2px_rgba(28,27,46,0.18)]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {phone && f.id === "mine" ? "Mine" : f.label}
            </button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-2 text-sm text-muted-foreground max-md:hidden">
          Section
          <select
            value={section}
            onChange={(e) => setSection(e.target.value)}
            className="h-11 max-w-[240px] rounded-xl border-[1.5px] border-input bg-background px-2.5 text-[15px] text-foreground [field-sizing:content]"
          >
            <option value="all">All sections</option>
            {sections.map(([id, title]) => (
              <option key={id} value={id}>
                {title || "Untitled"}
              </option>
            ))}
          </select>
        </label>
      </div>

      {selected.size > 0 ? (
        <div
          role="toolbar"
          aria-label="Selected pages"
          className="ink-bar mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[14px] py-2 pl-[18px] pr-2 text-[15px]"
        >
          <span className="font-semibold">{selectionLabel(selected.size)}</span>
          <span className="flex-1" />
          <Button size="sm" variant="quiet" className={BAR_BUTTON} onClick={() => void favoriteSelected()}>
            <Star aria-hidden />
            Add to favorites
          </Button>
          <Button size="sm" variant="quiet" className={BAR_BUTTON} onClick={() => setMoving(true)}>
            <FolderInput aria-hidden />
            Move into a page
          </Button>
          <Button size="sm" variant="quiet" className={BAR_BUTTON} onClick={() => void trashSelected()}>
            <Trash2 aria-hidden />
            Move to trash
          </Button>
          <Button size="sm" variant="quiet" className="h-9 rounded-[10px] px-3.5 font-semibold" onClick={() => {
              setSelected(new Set());
              setSelecting(false);
            }}
          >
            Clear
          </Button>
        </div>
      ) : null}

      {phone && selecting ? (
        <div className="mt-2 flex items-center justify-between gap-3 text-[15px]">
          <span className="text-muted-foreground">{section === "all" ? "Choose pages" : `In ${sections.find(([id]) => id === section)?.[1] || "Untitled"}`}</span>
          <button
            type="button"
            className="h-11 px-1 font-semibold text-[var(--ink-violet)]"
            onClick={() => {
              setSelected(new Set());
              setSelecting(false);
            }}
          >
            Done
          </button>
        </div>
      ) : phone && section !== "all" ? (
        <div className="mt-2 flex items-center justify-between gap-3 text-[15px]">
          <span className="truncate text-muted-foreground">In {sections.find(([id]) => id === section)?.[1] || "Untitled"}</span>
          <button type="button" className="h-11 shrink-0 px-1 font-semibold text-[var(--ink-violet)]" onClick={() => setSection("all")}>
            All sections
          </button>
        </div>
      ) : null}
      {phone && q.isLoading ? (
        <div className="mt-4 space-y-3" aria-busy>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-11 w-full rounded-xl" />
          ))}
        </div>
      ) : phone ? (
        <PhoneList
          pages={shown}
          slug={workspace.slug}
          grouped={sort === "edited"}
          meetingPageIds={meetingPageIds}
          favorites={favoriteIds}
          selecting={selecting}
          selected={selected}
          onToggle={(id) => setSelected(toggleSelected(selected, id))}
          onFavorite={(page, on) => void actions.setFavorite(page, on).then(() => toast(on ? "Added to favorites" : "Removed from favorites"))}
          onTrash={(page) => void trashPages([page])}
        />
      ) : (
      <div className="-mx-3 mt-4 overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse text-[15px]">
          <thead>
            <tr className="h-10 border-b text-left text-[13px] font-semibold text-muted-foreground">
              <th className="w-10 pl-3">
                <input
                  type="checkbox"
                  aria-label="Select all shown"
                  checked={allShownSelected(selected, shownIds)}
                  onChange={() => setSelected(toggleAllShown(selected, shownIds))}
                  className="block h-[18px] w-[18px] accent-primary"
                />
              </th>
              <SortHeader label="Title" column="title" order={order} onSort={sortBy} />
              <SortHeader label="Section" column="section" order={order} onSort={sortBy} />
              <SortHeader label="Created by" column="owner" order={order} onSort={sortBy} />
              <SortHeader label="Last edited" column="edited" order={order} onSort={sortBy} alignRight />
            </tr>
          </thead>
          <tbody>
            {q.isLoading
              ? Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} className="h-[52px] border-b">
                    <td colSpan={5} className="py-2.5">
                      <Skeleton className="h-4 w-1/2" />
                    </td>
                  </tr>
                ))
              : shown.map((page) => (
                  <Row
                    key={page.id}
                    page={page}
                    href={pagePath(workspace.slug, page.id)}
                    isMeeting={meetingPageIds.has(page.id)}
                    owner={ownerOf(page)}
                    selected={selected.has(page.id)}
                    onToggle={() => setSelected(toggleSelected(selected, page.id))}
                  />
                ))}
          </tbody>
        </table>
      </div>
      )}

      {q.error ? (
        <p className="mt-6 text-muted-foreground">
          Couldn't load your pages.{" "}
          <button type="button" className="font-semibold text-primary underline decoration-input underline-offset-[3px] hover:decoration-foreground" onClick={() => void q.refetch()}>
            Try again
          </button>
        </p>
      ) : !q.isLoading && shown.length === 0 ? (
        <div className="mt-6 flex flex-col items-start gap-2">
          <p className="text-muted-foreground">
            {rows.length === 0 ? "No pages yet. Make one to start." : "Nothing matches these filters."}
          </p>
          {rows.length > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setText("");
                setFilter("all");
                setSection("all");
              }}
            >
              Clear filters
            </Button>
          ) : null}
        </div>
      ) : null}

      {q.hasNextPage ? (
        <Button className="mx-auto mt-5 flex h-11 rounded-xl border-0 bg-selected px-5 text-[15px] font-semibold hover:bg-[var(--sidebar-hover)]" variant="secondary" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
          {q.isFetchingNextPage ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </div>
    </>
  );
}

/** "…" at the top of a phone: the order, one section of the list, and choosing several. */
function PhoneListMenu({
  sort,
  onSort,
  sections,
  section,
  onSection,
  selecting,
  onSelecting,
}: {
  sort: LibrarySort;
  onSort: (sort: LibrarySort) => void;
  sections: ReadonlyArray<[string, string]>;
  section: string;
  onSection: (id: string) => void;
  selecting: boolean;
  onSelecting: () => void;
}) {
  const choice = (label: string, on: boolean, pick: () => void, key = label) => (
    <DropdownMenuItem key={key} role="menuitemradio" aria-checked={on} onSelect={pick}>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {on ? <Check className="!text-foreground" aria-hidden /> : null}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Sort and more" className="head-button">
        <MoreGlyph />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {choice("Last edited first", sort === "edited", () => onSort("edited"))}
        {choice("By title", sort === "title", () => onSort("title"))}
        {sections.length > 1 || section !== "all" ? (
          <>
            <DropdownMenuSeparator />
            {choice("All sections", section === "all", () => onSection("all"))}
            {sections.map(([id, title]) => choice(title || "Untitled", section === id, () => onSection(id), id))}
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSelecting}>
          <ListChecks aria-hidden />
          {selecting ? "Stop choosing" : "Select pages"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SortHeader({
  label,
  column,
  order,
  onSort,
  alignRight,
}: {
  label: string;
  column: LibraryColumn;
  order: LibraryOrder;
  onSort: (column: LibraryColumn) => void;
  alignRight?: boolean;
}) {
  const active = order.column === column;
  const { dir } = order;
  return (
    <th className={cn("px-2 font-semibold", alignRight && "pr-3 text-right")} aria-sort={active ? (dir === "up" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          "inline-flex h-8 items-center gap-1 rounded-lg px-1 transition-colors hover:bg-hover hover:text-foreground",
          active && "font-bold text-foreground",
        )}
      >
        {label}
        {active ? dir === "up" ? <ArrowUp className="h-3.5 w-3.5" aria-hidden /> : <ArrowDown className="h-3.5 w-3.5" aria-hidden /> : null}
      </button>
    </th>
  );
}

function Row({
  page,
  href,
  isMeeting,
  owner,
  selected,
  onToggle,
}: {
  page: PublicLibraryPage;
  href: string;
  isMeeting: boolean;
  owner: string;
  selected: boolean;
  onToggle: () => void;
}) {
  const Icon = isMeeting ? AudioLines : FileText;
  const title = pageTitle(page);
  const { openPage } = useBeside();
  return (
    <tr className={cn("group/row h-[52px] border-b transition-colors hover:bg-hover", selected && "bg-sidebar hover:bg-sidebar")}>
      <td className="pl-3">
        <input
          type="checkbox"
          aria-label={`Select ${title}`}
          checked={selected}
          onChange={onToggle}
          className="block h-[18px] w-[18px] accent-primary"
        />
      </td>
      <td className="px-3">
        <div className="flex items-center gap-1">
        <Link href={href} className="flex min-w-0 flex-1 items-center gap-2.5 font-semibold text-foreground">
          {page.icon ? (
            <span className="w-[18px] text-center text-[15px] leading-none" aria-hidden>
              {page.icon}
            </span>
          ) : (
            <Icon className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className={cn("truncate", !page.title && "text-faint")}>{title}</span>
        </Link>
        <button
          type="button"
          aria-label={`Open ${title} beside`}
          title="Open beside"
          onClick={() => openPage(page.id)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground opacity-0 hover:bg-selected hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 [@media(pointer:coarse)]:hidden"
        >
          <PanelRight className="h-[18px] w-[18px]" aria-hidden />
        </button>
        </div>
      </td>
      <td className="max-w-[200px] truncate px-3">
        {page.root.id === page.id ? "Top level" : page.root.title || "Untitled"}
      </td>
      <td className="px-3">{owner}</td>
      <td className="px-3 text-right text-muted-foreground">{formatAgo(page.updatedAt)}</td>
    </tr>
  );
}
