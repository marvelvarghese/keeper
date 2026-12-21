"use client";

import * as React from "react";
import Link from "next/link";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, AudioLines, FileText, Star, Trash2 } from "lucide-react";
import type { LibrarySort, PublicLibraryPage } from "@saas/contracts/pages";
import type { LibraryPageResult } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { usePageActions } from "@/components/pages/use-pages";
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

/**
 * All pages (KG-23): every page the member can open in one table — filter by
 * kind, by "created by me", by title and by top-level section; sort by title
 * or last edit; select rows to add to favorites or move to the trash, with Undo.
 */
export function LibraryScreen() {
  const { workspace, user } = useFrame();
  const orgId = workspace.id;
  const { client } = useSession();
  const actions = usePageActions(orgId, workspace.slug);
  const { toast } = useToast();
  const members = useMembers(orgId);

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

  const trashSelected = async () => {
    const pages = chosen;
    setSelected(new Set());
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
  const favoriteSelected = async () => {
    const pages = chosen;
    setSelected(new Set());
    await Promise.all(pages.map((p) => actions.setFavorite(p, true)));
    toast(pages.length === 1 ? "Added to favorites" : `Added ${pages.length} pages to favorites`);
  };
  const sortBy = (next: LibrarySort) => setSort(next);

  return (
    <div className="mx-auto w-full max-w-[1100px] px-6 pb-24 pt-8 md:px-12 md:pt-16">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold leading-8 sm:text-[30px] sm:leading-9">All pages</h1>
          <p className="mt-1 text-muted-foreground">Every page you can open in {workspace.name}.</p>
        </div>
        <Button variant="secondary" onClick={() => void actions.create(null)}>
          New page
        </Button>
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-2">
        <input
          aria-label="Filter by title"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Filter by title"
          className="h-8 w-full max-w-[240px] rounded-sm border border-input bg-transparent px-2.5 text-base text-foreground outline-none placeholder:text-faint focus:border-primary focus:ring-2 focus:ring-ring/35 md:text-sm touch:h-10"
        />
        <div role="radiogroup" aria-label="Show" className="flex flex-wrap gap-0.5">
          {LIBRARY_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={cn(
                "h-7 rounded-sm px-2 text-sm font-medium transition-colors touch:h-9",
                filter === f.id ? "bg-selected text-foreground" : "text-muted-foreground hover:bg-hover hover:text-foreground",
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
            className="h-8 rounded-sm border border-input bg-transparent px-2 text-sm text-foreground touch:h-10"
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
        <div role="toolbar" aria-label="Selected pages" className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-hover px-3 py-1.5 text-sm">
          <span className="font-medium">{selectionLabel(selected.size)}</span>
          <span className="flex-1" />
          <Button size="sm" variant="secondary" onClick={() => void favoriteSelected()}>
            <Star aria-hidden />
            Add to favorites
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void trashSelected()}>
            <Trash2 aria-hidden />
            Move to trash
          </Button>
          <Button size="sm" variant="quiet" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      ) : null}

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <thead>
            <tr className="border-b text-left text-xs font-medium text-muted-foreground">
              <th className="w-8 py-2 pl-1">
                <input
                  type="checkbox"
                  aria-label="Select all shown"
                  checked={allShownSelected(selected, shownIds)}
                  onChange={() => setSelected(toggleAllShown(selected, shownIds))}
                  className="h-3.5 w-3.5 accent-primary"
                />
              </th>
              <SortHeader label="Title" active={sort === "title"} dir="up" onClick={() => sortBy("title")} />
              <th className="px-2 py-2 font-medium">Section</th>
              <th className="px-2 py-2 font-medium">Created by</th>
              <SortHeader label="Last edited" active={sort === "edited"} dir="down" onClick={() => sortBy("edited")} alignRight />
            </tr>
          </thead>
          <tbody>
            {q.isLoading
              ? Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} className="border-b">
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
        <Button className="mt-4" variant="quiet" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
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
    <th className={cn("px-1 py-1 font-medium", alignRight && "text-right")} aria-sort={active ? (dir === "up" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "inline-flex h-7 items-center gap-1 rounded-sm px-1 transition-colors hover:bg-hover hover:text-foreground",
          active && "text-foreground",
        )}
      >
        {label}
        {active ? dir === "up" ? <ArrowUp className="h-3 w-3" aria-hidden /> : <ArrowDown className="h-3 w-3" aria-hidden /> : null}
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
    <tr className={cn("border-b transition-colors hover:bg-hover", selected && "bg-hover")}>
      <td className="py-1.5 pl-1">
        <input
          type="checkbox"
          aria-label={`Select ${title}`}
          checked={selected}
          onChange={onToggle}
          className="h-3.5 w-3.5 accent-primary"
        />
      </td>
      <td className="px-2 py-1.5">
        <Link href={href} className="flex min-w-0 items-center gap-2 font-medium text-foreground">
          {page.icon ? (
            <span className="w-[18px] text-center text-[15px] leading-none" aria-hidden>
              {page.icon}
            </span>
          ) : (
            <Icon className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
          )}
          <span className={cn("truncate", !page.title && "text-faint")}>{title}</span>
        </Link>
      </td>
      <td className="max-w-[200px] truncate px-2 py-1.5 text-muted-foreground">
        {page.root.id === page.id ? "Top level" : page.root.title || "Untitled"}
      </td>
      <td className="px-2 py-1.5 text-muted-foreground">{owner}</td>
      <td className="px-2 py-1.5 text-right text-muted-foreground">{formatAgo(page.updatedAt)}</td>
    </tr>
  );
}
