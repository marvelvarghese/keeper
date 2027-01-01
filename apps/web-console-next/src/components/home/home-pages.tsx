"use client";

import * as React from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { useChildren, useRecents } from "@/components/pages/use-pages";
import { useTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { Skeleton } from "@/components/ui/skeleton";
import { pageTitle } from "@/lib/page-tree";
import { sidebarTeamspaces } from "@/lib/teamspaces";
import { formatAgo } from "@/lib/relative-time";
import { pagePath, workspacePagesPath } from "@/lib/routes";
import { HomeSheets } from "./home-sheets";
import { HOME_HEADING } from "./home-view";

/** How many recent pages Home lists. */
const RECENT_SHOWN = 6;
/** …and how many are sheets on a wide screen (KL-3). */
const SHEETS = 4;

/** Home's pages: the ones opened last, as a list. */
export function useHomePages() {
  const { workspace } = useFrame();
  const recents = useRecents(workspace.id);
  const top = useChildren(workspace.id, null);
  const teamspaces = useTeamspaces(workspace.id);
  const loading = recents.isLoading || top.loading;
  // Pages may all be in teamspaces (KT-3): then "nothing here yet" would be wrong.
  const empty = !loading && sidebarTeamspaces(teamspaces.data).length === 0 && (top.pages?.length ?? 0) === 0 && (recents.data?.length ?? 0) === 0;
  return { recents, loading, empty };
}

export function HomePages({ state }: { state: ReturnType<typeof useHomePages> }) {
  const { workspace } = useFrame();
  const now = useMinute();
  const { recents, loading, empty } = state;
  const list = (recents.data ?? []).slice(0, RECENT_SHOWN);

  return (
    <section className="mt-11" aria-labelledby="recent-heading">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="recent-heading" className={HOME_HEADING}>
          Recent pages
        </h2>
        {empty ? null : (
          <Link href={workspacePagesPath(workspace.slug)} className="text-sm font-semibold text-muted-foreground underline-offset-[3px] hover:text-foreground hover:underline">
            All pages
          </Link>
        )}
      </div>
      {loading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-11 w-full rounded-xl" />
          ))}
        </div>
      ) : empty ? (
        <p className="text-[15px] text-faint">Nothing here yet. Write your first note<span className="max-md:hidden"> above</span>.</p>
      ) : list.length === 0 ? (
        <p className="text-[15px] text-faint">Pages you open show up here.</p>
      ) : (
        <>
        <HomeSheets recents={list.slice(0, SHEETS)} now={now} />
        <ul className="-mx-3 space-y-0.5 md:hidden">
          {list.map(({ page, visitedAt }) => (
            <li key={page.id}>
              <Link
                href={pagePath(workspace.slug, page.id)}
                className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-base hover:bg-hover"
              >
                {page.icon ? (
                  <span className="w-[18px] shrink-0 text-center leading-none" aria-hidden>
                    {page.icon}
                  </span>
                ) : (
                  <FileText className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className={page.title.trim() ? "min-w-0 flex-1 truncate font-semibold" : "min-w-0 flex-1 truncate text-faint"}>
                  {pageTitle(page)}
                </span>
                <span className="shrink-0 text-sm text-muted-foreground">{formatAgo(visitedAt, now)}</span>
              </Link>
            </li>
          ))}
        </ul>
        </>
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
