"use client";

import * as React from "react";
import Link from "next/link";
import { FileText, Plus } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { useChildren, useFavorites, usePageActions, useRecents } from "@/components/pages/use-pages";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { pageTitle } from "@/lib/page-tree";
import { formatAgo } from "@/lib/relative-time";
import { pagePath } from "@/lib/routes";

/**
 * Home's pages: "Recently visited" as a row of cards and "Favorites" as a
 * list, or, in a workspace with no pages yet, one "Create your first page".
 */
export function useHomePages() {
  const { workspace } = useFrame();
  const recents = useRecents(workspace.id);
  const favorites = useFavorites(workspace.id);
  const top = useChildren(workspace.id, null);
  const actions = usePageActions(workspace.id, workspace.slug);
  const loading = recents.isLoading || favorites.isLoading || top.loading;
  const empty = !loading && (top.pages?.length ?? 0) === 0 && (recents.data?.length ?? 0) === 0;
  return { recents, favorites, loading, empty, create: () => void actions.create(null) };
}

export function NewPageButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="secondary" onClick={onClick}>
      <Plus aria-hidden />
      New page
    </Button>
  );
}

export function HomePages({ state }: { state: ReturnType<typeof useHomePages> }) {
  const { workspace } = useFrame();
  const now = useMinute();
  const { recents, favorites, loading, empty, create } = state;

  if (empty) {
    return (
      <div className="mt-10">
        <Button onClick={create}>Create your first page</Button>
      </div>
    );
  }

  const recentList = recents.data ?? [];
  const favoriteList = favorites.data ?? [];

  return (
    <>
      <section className="mt-12" aria-labelledby="recent-heading">
        <h2 id="recent-heading" className="mb-3 text-xs font-medium text-muted-foreground">
          Recently visited
        </h2>
        {loading ? (
          <div className="flex gap-3 overflow-hidden" aria-busy>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[144px] w-[144px] shrink-0 rounded-lg" />
            ))}
          </div>
        ) : recentList.length === 0 ? (
          <p className="text-sm text-faint">Pages you open show up here</p>
        ) : (
          <ul className="scrollbar-thin -mx-6 flex snap-x gap-3 overflow-x-auto px-6 pb-2 md:-mx-1 md:px-1">
            {recentList.map(({ page, visitedAt }) => (
              <li key={page.id} className="shrink-0 snap-start scroll-ml-6 md:scroll-ml-1">
                <Link
                  href={pagePath(workspace.slug, page.id)}
                  className="flex h-[144px] w-[144px] flex-col rounded-lg border p-3 transition-colors hover:bg-hover"
                >
                  <span className="flex h-8 items-center">
                    {page.icon ? (
                      <span className="text-[26px] leading-none" aria-hidden>
                        {page.icon}
                      </span>
                    ) : (
                      <FileText className="h-6 w-6 text-faint" aria-hidden />
                    )}
                  </span>
                  <span className={page.title.trim() ? "mt-2 line-clamp-3 text-sm font-medium" : "mt-2 text-sm font-medium text-faint"}>
                    {pageTitle(page)}
                  </span>
                  <span className="mt-auto text-xs text-faint">{formatAgo(visitedAt, now)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {favoriteList.length > 0 ? (
        <section className="mt-10" aria-labelledby="favorites-heading">
          <h2 id="favorites-heading" className="mb-1 text-xs font-medium text-muted-foreground">
            Favorites
          </h2>
          <ul className="space-y-px">
            {favoriteList.map(({ page }) => (
              <li key={page.id}>
                <Link
                  href={pagePath(workspace.slug, page.id)}
                  className="-mx-2 flex h-8 items-center gap-2 rounded-sm px-2 text-sm hover:bg-hover touch:h-11 touch:text-[15px]"
                >
                  {page.icon ? (
                    <span className="w-[18px] text-center leading-none" aria-hidden>
                      {page.icon}
                    </span>
                  ) : (
                    <FileText className="h-[18px] w-[18px] text-faint" aria-hidden />
                  )}
                  <span className={page.title.trim() ? "truncate" : "truncate text-faint"}>{pageTitle(page)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

/** The time, refreshed each minute, so "2m ago" moves on. */
function useMinute(): Date {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}
