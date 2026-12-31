"use client";

import * as React from "react";
import Link from "next/link";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, AudioLines, FileText, Plus, Star, Trash2 } from "lucide-react";
import type { LibrarySort, PublicLibraryPage } from "@saas/contracts/pages";
import type { LibraryPageResult } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { useFavorites, usePageActions } from "@/components/pages/use-pages";
import { usePhone } from "@/components/phone/use-phone";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  LIBRARY_FILTERS,
  allShownSelected,
  filterLibrary,
  ownerName,
  selectionLabel,
  toggleAllShown,
  toggleSelected,
  trashedLabel,
  type LibraryFilter,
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
 * kind, by "created by me", by title and by top-level section; sort by title
 * or last edit; select rows to add to favorites or move to the trash, with Undo.
 */

// The selection bar's buttons on its dark ink, as the canvas draws them.
const BAR_BUTTON = "h-9 rounded-[10px] bg-[#34324f] px-3.5 font-semibold text-white hover:bg-[#3f3d5c] hover:text-white";
export function LibraryScreen() {
  const { workspace, user } = useFrame();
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

  const [sort, setSort] = React.useState<LibrarySort>("edited");
  const [filter, setFilter] = React.useState<LibraryFilter>("all");
  const [section, setSection] = React.useState<string>("all");
  const [text, setText] = React.useState("");
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  // Rows just moved to the trash: gone from the table at once, back on Undo.
  const [hidden, setHidden] = React.useState<Set<string>>(() => new Set());
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "library"] });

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
  const shown = React.useMemo(
    () => filterLibrary(rows, { filter: mine ? "all" : filter, text, meetingPageIds }),
    [rows, filter, mine, text, meetingPageIds],
  );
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
          void Promise.all(moved.map((p) => actions.restore(p))).then(refresh);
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
  const sortBy = (next: LibrarySort) => setSort(next);

  return (
    <div className="mx-auto w-full max-w-[1100px] px-6 pb-24 pt-8 md:px-12 md:pt-11">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="text-base text-muted-foreground">Everything you can open in {workspace.name}</p>
          <h1 className="text-[38px] font-bold leading-[1.04] tracking-[-0.025em] sm:text-[50px]">All pages</h1>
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

      <div className="mt-6 flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
        <input
          aria-label="Filter by title"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Filter by title"
          className="h-11 w-full max-w-[320px] flex-[1_1_220px] rounded-xl border-[1.5px] border-input bg-transparent px-3.5 text-[15px] text-foreground outline-none placeholder:text-faint focus:border-primary focus:ring-2 focus:ring-ring/35"
        />
        <div role="radiogroup" aria-label="Show" className="flex flex-wrap gap-0.5 rounded-xl bg-selected p-1">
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
              {f.label}
            </button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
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

      {phone ? (
        <div className="mt-4 flex items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            Sort
            <select value={sort} onChange={(e) => sortBy(e.target.value as LibrarySort)} className="h-11 rounded-xl border-[1.5px] border-input bg-background px-2.5 text-[15px] text-foreground">
              <option value="edited">Last edited</option>
              <option value="title">Title</option>
            </select>
          </label>
          {shown.length > 0 ? (
            <button
              type="button"
              aria-pressed={selecting}
              className="h-11 px-1 text-[15px] font-semibold text-foreground"
              onClick={() => {
                setSelected(new Set());
                setSelecting((on) => !on);
              }}
            >
              {selecting ? "Done" : "Select"}
            </button>
          ) : null}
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
              <SortHeader label="Title" active={sort === "title"} dir="up" onClick={() => sortBy("title")} />
              <th className="px-3 font-semibold">Section</th>
              <th className="px-3 font-semibold">Created by</th>
              <SortHeader label="Last edited" active={sort === "edited"} dir="down" onClick={() => sortBy("edited")} alignRight />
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
                    owner={ownerName(page.createdBy, members.data ?? [], user?.id ?? null)}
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
  );
}

function SortHeader({
  label,
  active,
  dir,
  onClick,
  alignRight,
}: {
  label: string;
  active: boolean;
  dir: "up" | "down";
  onClick: () => void;
  alignRight?: boolean;
}) {
  return (
    <th className={cn("px-2 font-semibold", alignRight && "pr-3 text-right")} aria-sort={active ? (dir === "up" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={onClick}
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
  return (
    <tr className={cn("h-[52px] border-b transition-colors hover:bg-hover", selected && "bg-sidebar hover:bg-sidebar")}>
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
        <Link href={href} className="flex min-w-0 items-center gap-2.5 font-semibold text-foreground">
          {page.icon ? (
            <span className="w-[18px] text-center text-[15px] leading-none" aria-hidden>
              {page.icon}
            </span>
          ) : (
            <Icon className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className={cn("truncate", !page.title && "text-faint")}>{title}</span>
        </Link>
      </td>
      <td className="max-w-[200px] truncate px-3">
        {page.root.id === page.id ? "Top level" : page.root.title || "Untitled"}
      </td>
      <td className="px-3">{owner}</td>
      <td className="px-3 text-right text-muted-foreground">{formatAgo(page.updatedAt)}</td>
    </tr>
  );
}
