"use client";

import * as React from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { useChildren, useRecents } from "@/components/pages/use-pages";
import { Skeleton } from "@/components/ui/skeleton";
import { pageTitle } from "@/lib/page-tree";
import { formatAgo } from "@/lib/relative-time";
import { pagePath, workspacePagesPath } from "@/lib/routes";
import { HOME_HEADING } from "./home-view";

/** How many recent pages Home lists. */
const RECENT_SHOWN = 6;

/** Home's pages: the ones opened last, as a list. */
export function useHomePages() {
  const { workspace } = useFrame();
  const recents = useRecents(workspace.id);
  const top = useChildren(workspace.id, null);
  const loading = recents.isLoading || top.loading;
  const empty = !loading && (top.pages?.length ?? 0) === 0 && (recents.data?.length ?? 0) === 0;
  return { recents, loading, empty };
}

export function HomePages({ state }: { state: ReturnType<typeof useHomePages> }) {
  const { workspace } = useFrame();
  const now = useMinute();
  const { recents, loading, empty } = state;
  const list = (recents.data ?? []).slice(0, RECENT_SHOWN);

  return (
    <section className="mt-12" aria-labelledby="recent-heading">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <h2 id="recent-heading" className={HOME_HEADING}>
          Recent pages
        </h2>
        {empty ? null : (
          <Link href={workspacePagesPath(workspace.slug)} className="text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            All pages
          </Link>
        )}
      </div>
      {loading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-8 w-full rounded-sm" />
          ))}
        </div>
      ) : empty ? (
        <p className="text-sm text-faint">Nothing here yet. Write your first note above.</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-faint">Pages you open show up here.</p>
      ) : (
        <ul className="-mx-2 space-y-px">
          {list.map(({ page, visitedAt }) => (
            <li key={page.id}>
              <Link
                href={pagePath(workspace.slug, page.id)}
                className="flex h-9 items-center gap-2.5 rounded-sm px-2 text-sm hover:bg-hover touch:h-11 touch:text-[15px]"
              >
                {page.icon ? (
                  <span className="w-[18px] shrink-0 text-center leading-none" aria-hidden>
                    {page.icon}
                  </span>
                ) : (
                  <FileText className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
                )}
                <span className={page.title.trim() ? "min-w-0 flex-1 truncate font-medium" : "min-w-0 flex-1 truncate text-faint"}>
                  {pageTitle(page)}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{formatAgo(visitedAt, now)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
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
