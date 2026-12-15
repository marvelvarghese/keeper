"use client";

/**
 * What quick find (cmd-K) searches: page titles.
 *
 *   empty query   the pages recently visited
 *   typed query   title matches, recent pages first, then pages already
 *                 loaded in the sidebar's tree, then the top level from the
 *                 server, then favourites and cached page records. All of
 *                 it is in the persisted query cache, so offline it finds
 *                 what this device knows (KN-4).
 *
 * This is a title match on the client. Full-text search over page content
 * (FTS over kp_blocks) is a later milestone (KP5); when it lands, the typed
 * branch asks the server instead and this file is the only one that changes.
 */

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { GetPageResponse, PublicFavorite, PublicPage } from "@saas/contracts/pages";
import { qk } from "@/lib/query-keys";
import { cachedTreePages, useChildren, useRecents } from "@/components/pages/use-pages";
import { pageTitle } from "@/lib/page-tree";
import { pagePath } from "@/lib/routes";
import type { SearchKind } from "@/lib/search-kinds";
import { useSession } from "@/lib/session";
import { useFrame } from "./frame-context";

export interface SearchResult {
  id: string;
  title: string;
  /** The page's emoji, when it has one. */
  icon?: string | null;
  /** Where choosing the result goes. */
  href: string;
  /** KG-30: a meeting's page, or any other page. */
  kind: "page" | "meeting";
}

export interface SearchState {
  results: SearchResult[];
  /** True while a query is in flight. */
  searching: boolean;
}

const MAX_RESULTS = 20;

export function useSearchResults(query: string, workspaceId: string, kind: SearchKind = "all"): SearchState {
  const { workspace } = useFrame();
  const qc = useQueryClient();
  const recents = useRecents(workspaceId);
  const top = useChildren(workspaceId, null);
  // KG-30: the recent meetings, so a meeting's page is known as one and a
  // meeting can be found by its title.
  const { client } = useSession();
  const meetings = useQuery({
    queryKey: [...qk.meetings(workspaceId), "search"],
    queryFn: () => client.meetings.list(workspaceId, { limit: 100 }),
    staleTime: 60_000,
  });

  return React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const seen = new Set<string>();
    const results: SearchResult[] = [];
    const meetingPages = new Set((meetings.data?.meetings ?? []).map((m) => m.pageId));
    const add = (page: PublicPage) => {
      if (seen.has(page.id) || page.trashedAt || results.length >= MAX_RESULTS) return;
      const title = pageTitle(page);
      if (q && !title.toLowerCase().includes(q)) return;
      const pageKind = meetingPages.has(page.id) ? "meeting" : "page";
      // KG-30: narrowed before the cap, so a filter never comes up empty
      // because the other kind filled the list.
      if (kind === "pages" && pageKind !== "page") return;
      if (kind === "meetings" && pageKind !== "meeting") return;
      seen.add(page.id);
      results.push({
        id: page.id,
        title,
        icon: page.icon,
        href: pagePath(workspace.slug, page.id),
        kind: pageKind,
      });
    };
    (recents.data ?? []).forEach((r) => add(r.page));
    if (q) {
      // The tree's cache is read on each new query.
      cachedTreePages(qc, workspaceId).forEach(add);
      (top.pages ?? []).forEach(add);
      // Then favourites and every page record kept (the offline set's
      // included, KN-4): all in the persisted cache, so this works offline.
      (qc.getQueryData<PublicFavorite[]>(qk.favorites(workspaceId)) ?? []).forEach((f) => add(f.page));
      for (const [, data] of qc.getQueriesData<GetPageResponse>({ queryKey: [...qk.pages(workspaceId), "page"] })) {
        if (data) add(data.page);
      }
    }
    // Meetings matched by title, after the pages already found.
    for (const m of q && kind !== "pages" ? (meetings.data?.meetings ?? []) : []) {
      if (results.length >= MAX_RESULTS) break;
      if (seen.has(m.pageId)) continue;
      const title = m.title.trim() || "Untitled meeting";
      if (!title.toLowerCase().includes(q)) continue;
      seen.add(m.pageId);
      results.push({ id: m.pageId, title, icon: null, href: pagePath(workspace.slug, m.pageId), kind: "meeting" });
    }
    return { results, searching: recents.isLoading || (q !== "" && top.loading) };
  }, [query, recents.data, recents.isLoading, top.pages, top.loading, meetings.data, kind, qc, workspaceId, workspace.slug]);
}
