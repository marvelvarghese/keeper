"use client";

import * as React from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Bot, X } from "lucide-react";
import type { PublicPageVersion } from "@saas/contracts/pages";
import { cn } from "@/lib/cn";
import { groupVersions, type Names } from "@/lib/history";
import { useMembers } from "@/lib/use-members";
import { useSession } from "@/lib/session";

/**
 * A page's history (KC-5, design §4): a 320px panel at the right on the
 * sidebar's background, full screen on a phone. Versions grouped by day,
 * newest first, 50 at a time; one line each with the time and who wrote it
 * (an agent with a bot glyph, a restore marked "Restored"). Choosing one asks
 * the page to show it read-only. Escape closes it.
 */
export function HistoryPanel({
  orgId,
  pageId,
  selectedId,
  onSelect,
  onClose,
}: {
  orgId: string;
  pageId: string;
  selectedId: string | null;
  onSelect: (version: PublicPageVersion) => void;
  onClose: () => void;
}) {
  const { client } = useSession();
  const members = useMembers(orgId);
  const agents = useQuery({
    queryKey: ["agent-connections", orgId],
    queryFn: async () => (await client.agents.list(orgId)).connections,
    staleTime: 60_000,
    retry: false,
  });
  const list = useInfiniteQuery({
    queryKey: ["page-versions", orgId, pageId],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      client.pages.listVersions(orgId, pageId, pageParam ? { cursor: pageParam } : {}),
    getNextPageParam: (last) => last.nextCursor,
  });

  const names: Names = React.useMemo(() => {
    const people = new Map<string, string>();
    for (const m of members.data ?? []) {
      const name = m.displayName?.trim() || m.email || "";
      if (name) people.set(m.subjectId, name);
    }
    const agentNames = new Map<string, string>();
    for (const c of agents.data ?? []) agentNames.set(c.id, c.name);
    return { people, agents: agentNames };
  }, [members.data, agents.data]);

  const versions = React.useMemo(() => (list.data?.pages ?? []).flatMap((p) => p.versions), [list.data]);
  const byId = React.useMemo(() => new Map(versions.map((v) => [v.id, v])), [versions]);
  const days = React.useMemo(() => groupVersions(versions, names), [versions, names]);

  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    closeRef.current?.focus();
  }, []);
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      aria-label="Page history"
      className={cn(
        "flex flex-col bg-sidebar text-sm",
        "max-md:fixed max-md:inset-0 max-md:z-50 max-md:pt-[env(safe-area-inset-top)]",
        "md:sticky md:top-0 md:h-[calc(100dvh-var(--topbar-h,44px))] md:w-[320px] md:shrink-0 md:border-l md:border-border",
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between px-3">
        <h2 className="font-medium text-foreground">History</h2>
        <button
          ref={closeRef}
          type="button"
          aria-label="Close history"
          onClick={onClose}
          className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10 touch:w-10"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {list.isPending ? <p className="px-2 py-2 text-faint">Loading…</p> : null}
        {list.isError ? <p className="px-2 py-2 text-faint">Couldn&apos;t load the history.</p> : null}
        {list.isSuccess && versions.length === 0 ? (
          <p className="px-2 py-2 text-faint">No earlier versions yet. Each stretch of writing is kept when you pause, and Cmd-S keeps one now.</p>
        ) : null}
        {days.map((day) => (
          <section key={day.label} aria-label={day.label} className="mt-2">
            <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{day.label}</h3>
            <ul>
              {day.lines.map((line) => {
                const selected = line.id === selectedId;
                return (
                  <li key={line.id}>
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => {
                        const version = byId.get(line.id);
                        if (version) onSelect(version);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left hover:bg-hover touch:min-h-11",
                        selected && "bg-selected",
                      )}
                    >
                      <span className="w-12 shrink-0 tabular-nums text-muted-foreground">{line.time}</span>
                      <span className="flex min-w-0 flex-1 items-center gap-1 truncate text-foreground">
                        {line.agent ? <Bot className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Agent" /> : null}
                        <span className="truncate">{line.who}</span>
                      </span>
                      {line.note ? <span className="shrink-0 text-xs text-faint">{line.note}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {list.hasNextPage ? (
          <button
            type="button"
            onClick={() => void list.fetchNextPage()}
            disabled={list.isFetchingNextPage}
            className="mt-2 w-full rounded-[4px] px-2 py-1.5 text-left text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            {list.isFetchingNextPage ? "Loading…" : "Older versions"}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
