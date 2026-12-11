"use client";

import * as React from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { PagesPage } from "@saas/sdk";
import type {
  GetPageResponse,
  PublicFavorite,
  PublicPage,
  PublicRecent,
  UpdatePageRequest,
} from "@saas/contracts/pages";
import { useToast } from "@/components/ui/toast";
import { appConfig } from "@/lib/app-config";
import { qk } from "@/lib/query-keys";
import {
  insertSibling,
  parseExpanded,
  patchInList,
  removeFromList,
  serializeExpanded,
  settleInList,
  treeStateKey,
  type MoveIntent,
} from "@/lib/page-tree";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/**
 * Pages on the client: the queries every screen shares (a parent's children,
 * a page, favorites, recents, the trash) and the actions that change them.
 *
 * Actions edit the cache first and roll it back if the server says no; on
 * success they settle the one list or page the answer concerns. Nothing
 * refetches the whole tree.
 */

const PAGE_SIZE = 100;

type ChildrenData = InfiniteData<PagesPage, string | undefined>;

interface ErrorLike {
  code?: string;
  message?: string;
}

// --- Queries ---------------------------------------------------------------

/** One parent's children (null: the top level), in order, paged by 100. */
export function useChildren(orgId: string, parentId: string | null, enabled = true) {
  const { client } = useSession();
  const q = useInfiniteQuery<PagesPage, ErrorLike, ChildrenData, QueryKey, string | undefined>({
    queryKey: qk.pageChildren(orgId, parentId),
    queryFn: ({ pageParam }) => {
      const query: { parent: string | null; limit: number; cursor?: string } = { parent: parentId, limit: PAGE_SIZE };
      if (pageParam) query.cursor = pageParam;
      return client.pages.list(orgId, query);
    },
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
  });
  const pages = React.useMemo(() => flatten(q.data), [q.data]);
  return {
    pages,
    loading: q.isLoading,
    error: q.error,
    hasMore: q.hasNextPage,
    loadingMore: q.isFetchingNextPage,
    loadMore: () => void q.fetchNextPage(),
  };
}

/** A page and its breadcrumb. Opening it records the visit (recents). */
export function usePage(orgId: string, pageId: string) {
  const { client } = useSession();
  return useQuery<GetPageResponse, ErrorLike>({
    queryKey: qk.page(orgId, pageId),
    queryFn: () => client.pages.get(orgId, pageId),
  });
}

export function useFavorites(orgId: string) {
  const { client } = useSession();
  return useQuery<PublicFavorite[], ErrorLike>({
    queryKey: qk.favorites(orgId),
    queryFn: async () => (await client.pages.listFavorites(orgId)).favorites,
  });
}

export function useRecents(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<PublicRecent[], ErrorLike>({
    queryKey: qk.recents(orgId),
    queryFn: async () => (await client.pages.listRecents(orgId, { limit: 20 })).recents,
    enabled,
  });
}

export function useTrash(orgId: string, enabled: boolean) {
  const { client } = useSession();
  const q = useInfiniteQuery<PagesPage, ErrorLike, ChildrenData, QueryKey, string | undefined>({
    queryKey: qk.trash(orgId),
    queryFn: ({ pageParam }) => client.pages.listTrash(orgId, pageParam ? { cursor: pageParam, limit: 50 } : { limit: 50 }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
  });
  const pages = React.useMemo(() => flatten(q.data), [q.data]);
  return { pages, loading: q.isLoading, hasMore: q.hasNextPage, loadMore: () => void q.fetchNextPage() };
}

// --- The cache ---------------------------------------------------------------

function flatten(data: ChildrenData | undefined): PublicPage[] | undefined {
  return data ? data.pages.flatMap((p) => p.pages) : undefined;
}

/** A parent's loaded children, when they are in the cache. */
export function cachedChildren(qc: QueryClient, orgId: string, parentId: string | null): PublicPage[] | undefined {
  return flatten(qc.getQueryData<ChildrenData>(qk.pageChildren(orgId, parentId)));
}

/** Every page loaded anywhere in the tree (for quick find and ancestry). */
export function cachedTreePages(qc: QueryClient, orgId: string): PublicPage[] {
  const out: PublicPage[] = [];
  for (const [, data] of qc.getQueriesData<ChildrenData>({ queryKey: [...qk.pages(orgId), "children"] })) {
    const list = flatten(data);
    if (list) out.push(...list);
  }
  return out;
}

/** Edit one parent's loaded children; a list not loaded is left to load fresh. */
function editChildren(
  qc: QueryClient,
  orgId: string,
  parentId: string | null,
  edit: (list: PublicPage[]) => PublicPage[],
): void {
  qc.setQueryData<ChildrenData>(qk.pageChildren(orgId, parentId), (data) => {
    if (!data) return data;
    const list = edit(flatten(data) ?? []);
    const last = data.pages[data.pages.length - 1];
    // Collapsed into one page that keeps the last cursor, so "load more"
    // continues from where the server left off.
    return { pages: [{ pages: list, nextCursor: last?.nextCursor ?? null }], pageParams: [data.pageParams[0]] };
  });
}

/** Change a page wherever it is shown: tree, page, breadcrumbs, favorites, recents. */
function patchEverywhere(qc: QueryClient, orgId: string, id: string, patch: Partial<PublicPage>): void {
  for (const [key, data] of qc.getQueriesData<ChildrenData>({ queryKey: [...qk.pages(orgId), "children"] })) {
    if (data && flatten(data)?.some((p) => p.id === id)) {
      qc.setQueryData<ChildrenData>(key, {
        ...data,
        pages: data.pages.map((pg) => ({ ...pg, pages: patchInList(pg.pages, id, patch) })),
      });
    }
  }
  for (const [key, data] of qc.getQueriesData<GetPageResponse>({ queryKey: [...qk.pages(orgId), "page"] })) {
    if (!data) continue;
    const crumbPatch: { title?: string; icon?: string | null } = {};
    if (patch.title !== undefined) crumbPatch.title = patch.title;
    if (patch.icon !== undefined) crumbPatch.icon = patch.icon;
    const touchesCrumb = data.breadcrumb.some((c) => c.id === id);
    if (data.page.id !== id && !touchesCrumb) continue;
    qc.setQueryData<GetPageResponse>(key, {
      page: data.page.id === id ? { ...data.page, ...patch } : data.page,
      breadcrumb: touchesCrumb ? data.breadcrumb.map((c) => (c.id === id ? { ...c, ...crumbPatch } : c)) : data.breadcrumb,
    });
  }
  qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) =>
    list?.map((f) => (f.page.id === id ? { ...f, page: { ...f.page, ...patch } } : f)),
  );
  qc.setQueryData<PublicRecent[]>(qk.recents(orgId), (list) =>
    list?.map((r) => (r.page.id === id ? { ...r, page: { ...r.page, ...patch } } : r)),
  );
}

/** Everything cached about this workspace's pages, to put back on failure. */
function snapshot(qc: QueryClient, orgId: string): () => void {
  const saved = qc.getQueriesData({ queryKey: qk.pages(orgId) });
  return () => {
    for (const [key, data] of saved) qc.setQueryData(key, data);
  };
}

/** Is `id` inside `ancestorId`'s subtree, as far as the cache knows? */
export function isCachedDescendant(qc: QueryClient, orgId: string, ancestorId: string, id: string): boolean {
  const parentOf = new Map(cachedTreePages(qc, orgId).map((p) => [p.id, p.parentId]));
  let cur = parentOf.get(id) ?? null;
  for (let i = 0; cur && i < 1000; i++) {
    if (cur === ancestorId) return true;
    cur = parentOf.get(cur) ?? null;
  }
  return false;
}

function findCached(qc: QueryClient, orgId: string, id: string): PublicPage | undefined {
  return (
    cachedTreePages(qc, orgId).find((p) => p.id === id) ??
    qc.getQueryData<GetPageResponse>(qk.page(orgId, id))?.page
  );
}

// --- Expanded pages: one store per workspace, remembered in this browser -----

type Listener = () => void;
const expandedStores = new Map<string, { value: Set<string>; listeners: Set<Listener> }>();

function expandedStore(orgId: string) {
  let store = expandedStores.get(orgId);
  if (!store) {
    let raw: string | null = null;
    try {
      raw = typeof window === "undefined" ? null : window.localStorage.getItem(treeStateKey(appConfig().storagePrefix, orgId));
    } catch {
      raw = null;
    }
    store = { value: parseExpanded(raw), listeners: new Set() };
    expandedStores.set(orgId, store);
  }
  return store;
}

function setExpanded(orgId: string, edit: (set: Set<string>) => void): void {
  const store = expandedStore(orgId);
  const next = new Set(store.value);
  edit(next);
  if (next.size === store.value.size && [...next].every((id) => store.value.has(id))) return;
  store.value = next;
  try {
    window.localStorage.setItem(treeStateKey(appConfig().storagePrefix, orgId), serializeExpanded(next));
  } catch {
    /* not remembered, still works */
  }
  store.listeners.forEach((l) => l());
}

const EMPTY = new Set<string>();

export function useExpanded(orgId: string) {
  const expanded = React.useSyncExternalStore(
    (l) => {
      const s = expandedStore(orgId);
      s.listeners.add(l);
      return () => s.listeners.delete(l);
    },
    () => expandedStore(orgId).value,
    () => EMPTY,
  );
  const toggle = React.useCallback(
    (id: string, open?: boolean) =>
      setExpanded(orgId, (s) => {
        const want = open ?? !s.has(id);
        if (want) s.add(id);
        else s.delete(id);
      }),
    [orgId],
  );
  const expandAll = React.useCallback((ids: string[]) => setExpanded(orgId, (s) => ids.forEach((id) => s.add(id))), [orgId]);
  return { expanded, toggle, expandAll };
}

// --- Actions -----------------------------------------------------------------

function errorLine(err: unknown, fallback: string): string {
  const code = (err as ErrorLike | null)?.code;
  if (code === "page_cycle") return "Can't move a page inside itself";
  if (code === "page_in_trash") return "That page is in the trash";
  if (code === "rate_limited") return "Too many changes at once. Try again in a moment.";
  if (code === "forbidden" || code === "not_found") return "You can't change that page";
  return fallback;
}

export function usePageActions(orgId: string, workspaceSlug: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const { toggle } = useExpanded(orgId);

  return React.useMemo(() => {
    /** Create a page (inside `parentId`, or at the top level) and open it. */
    const create = async (parentId: string | null = null, opts: { open?: boolean; title?: string } = {}) => {
      try {
        const body: { parentId: string | null; title?: string } = { parentId };
        if (opts.title !== undefined) body.title = opts.title;
        const { page } = await client.pages.create(orgId, body);
        editChildren(qc, orgId, parentId, (list) => insertSibling(list, page));
        if (parentId) {
          patchEverywhere(qc, orgId, parentId, { hasChildren: true });
          toggle(parentId, true);
        }
        if (opts.open !== false) router.push(pagePath(workspaceSlug, page.id));
        return page;
      } catch (err) {
        toast(errorLine(err, "Couldn't create a page"));
        return null;
      }
    };

    /** Show a change at once (as the title is typed); nothing is sent. */
    const preview = (id: string, patch: Partial<PublicPage>) => patchEverywhere(qc, orgId, id, patch);

    /** Rename, re-icon, or change cover: shown at once, put back if the server refuses. */
    const update = async (id: string, patch: Pick<UpdatePageRequest, "title" | "icon" | "cover">) => {
      const rollback = snapshot(qc, orgId);
      const local: Partial<PublicPage> = {};
      if (patch.title !== undefined) local.title = patch.title;
      if (patch.icon !== undefined) local.icon = patch.icon;
      if (patch.cover !== undefined) local.cover = patch.cover;
      patchEverywhere(qc, orgId, id, local);
      try {
        const { page } = await client.pages.update(orgId, id, patch);
        patchEverywhere(qc, orgId, id, { title: page.title, icon: page.icon, cover: page.cover, updatedAt: page.updatedAt });
        return true;
      } catch (err) {
        rollback();
        toast(errorLine(err, "Couldn't save that change"));
        return false;
      }
    };

    /** Move under `parentId`, after or before a sibling. Snaps back on refusal. */
    const move = async (intent: MoveIntent) => {
      const current = findCached(qc, orgId, intent.id);
      if (!current) return;
      const rollback = snapshot(qc, orgId);
      const from = current.parentId;
      const moved: PublicPage = { ...current, parentId: intent.parentId };
      editChildren(qc, orgId, from, (list) => removeFromList(list, intent.id));
      const placement = intent.afterId !== undefined ? { afterId: intent.afterId } : intent.beforeId !== undefined ? { beforeId: intent.beforeId } : {};
      editChildren(qc, orgId, intent.parentId, (list) => insertSibling(list, moved, placement));
      if (from && from !== intent.parentId) {
        const left = cachedChildren(qc, orgId, from);
        if (left && left.length === 0) patchEverywhere(qc, orgId, from, { hasChildren: false });
      }
      if (intent.parentId) {
        patchEverywhere(qc, orgId, intent.parentId, { hasChildren: true });
        toggle(intent.parentId, true);
      }
      try {
        const body: UpdatePageRequest = { parentId: intent.parentId };
        if (intent.afterId !== undefined) body.afterId = intent.afterId;
        if (intent.beforeId !== undefined) body.beforeId = intent.beforeId;
        const { page } = await client.pages.update(orgId, intent.id, body);
        editChildren(qc, orgId, page.parentId, (list) => settleInList(list, page));
        // The page's breadcrumb, and its descendants', changed with it.
        if (from !== page.parentId) void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "page"] });
      } catch (err) {
        rollback();
        toast(errorLine(err, "Couldn't move that page"));
      }
    };

    /** To the trash, with its subtree. */
    const trash = async (page: Pick<PublicPage, "id" | "parentId">) => {
      const rollback = snapshot(qc, orgId);
      editChildren(qc, orgId, page.parentId, (list) => removeFromList(list, page.id));
      if (page.parentId) {
        const left = cachedChildren(qc, orgId, page.parentId);
        if (left && left.length === 0) patchEverywhere(qc, orgId, page.parentId, { hasChildren: false });
      }
      qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) => list?.filter((f) => f.page.id !== page.id));
      try {
        await client.pages.trash(orgId, page.id);
        toast("Moved to trash");
        // Pages shown read-only now, the trash, and favorites under the page.
        void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "page"] });
        void qc.invalidateQueries({ queryKey: qk.trash(orgId) });
        void qc.invalidateQueries({ queryKey: qk.favorites(orgId) });
        void qc.invalidateQueries({ queryKey: qk.recents(orgId) });
        return true;
      } catch (err) {
        rollback();
        toast(errorLine(err, "Couldn't move that page to the trash"));
        return false;
      }
    };

    const restore = async (page: Pick<PublicPage, "id" | "parentId" | "title">) => {
      qc.setQueryData<ChildrenData>(qk.trash(orgId), (data) =>
        data ? { ...data, pages: data.pages.map((p) => ({ ...p, pages: removeFromList(p.pages, page.id) })) } : data,
      );
      try {
        const { page: back } = await client.pages.restore(orgId, page.id);
        // Back in place, or at the top level when its parent is still trashed.
        void qc.invalidateQueries({ queryKey: qk.pageChildren(orgId, back.parentId) });
        if (back.parentId) patchEverywhere(qc, orgId, back.parentId, { hasChildren: true });
        void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "page"] });
        void qc.invalidateQueries({ queryKey: qk.favorites(orgId) });
        void qc.invalidateQueries({ queryKey: qk.recents(orgId) });
        return true;
      } catch (err) {
        void qc.invalidateQueries({ queryKey: qk.trash(orgId) });
        toast(errorLine(err, "Couldn't restore that page"));
        return false;
      } finally {
        void qc.invalidateQueries({ queryKey: qk.trash(orgId) });
      }
    };

    const purge = async (page: Pick<PublicPage, "id">) => {
      try {
        await client.pages.purge(orgId, page.id);
        qc.setQueryData<ChildrenData>(qk.trash(orgId), (data) =>
          data ? { ...data, pages: data.pages.map((p) => ({ ...p, pages: removeFromList(p.pages, page.id) })) } : data,
        );
        qc.removeQueries({ queryKey: qk.page(orgId, page.id) });
        void qc.invalidateQueries({ queryKey: qk.recents(orgId) });
        return true;
      } catch (err) {
        toast(errorLine(err, "Couldn't delete that page"));
        return false;
      }
    };

    const setFavorite = async (page: PublicPage, on: boolean) => {
      const rollback = snapshot(qc, orgId);
      qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) => {
        const rest = (list ?? []).filter((f) => f.page.id !== page.id);
        return on ? [...rest, { page, position: "￿", createdAt: new Date().toISOString() }] : rest;
      });
      try {
        if (on) {
          const { favorite } = await client.pages.addFavorite(orgId, page.id);
          qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) =>
            list?.map((f) => (f.page.id === page.id ? favorite : f)),
          );
        } else {
          await client.pages.removeFavorite(orgId, page.id);
        }
      } catch (err) {
        rollback();
        toast(errorLine(err, "Couldn't change favorites"));
      }
    };

    return { create, preview, update, move, trash, restore, purge, setFavorite };
  }, [client, qc, orgId, workspaceSlug, router, toast, toggle]);
}
