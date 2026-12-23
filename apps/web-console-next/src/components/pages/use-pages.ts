"use client";

import * as React from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { PagesPage } from "@saas/sdk";
import type { AuthUser } from "@saas/contracts/auth";
import type {
  GetPageResponse,
  PublicFavorite,
  PublicPage,
  PublicRecent,
  UpdatePageRequest,
} from "@saas/contracts/pages";
import { sendUnsentPage } from "@/components/app/use-device-sync";
import { useToast } from "@/components/ui/toast";
import { appConfig } from "@/lib/app-config";
import { appendNoteToPage } from "@/lib/capture";
import { newClientPageId, type OutboxContext, type OutboxOp } from "@/lib/outbox";
import { awaitPageCreated, outboxFor, seedLocalPage } from "@/lib/outbox-runtime";
import {
  applyOptimistic,
  findCached,
  flatten,
  localPageRecord,
  patchEverywhere,
  seedPageRecords,
  undoRefused,
} from "@/lib/page-cache";
import { isMeetingPage, isUnfiled, isUnfiledMeeting } from "@/lib/meetings/filing";
import { qk } from "@/lib/query-keys";
import {
  pageTitle,
  parseExpanded,
  removeFromList,
  serializeExpanded,
  treeStateKey,
  type MoveIntent,
} from "@/lib/page-tree";
import { pagePath } from "@/lib/routes";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { useSession } from "@/lib/session";

/**
 * Pages on the client: the queries every screen shares (a parent's children,
 * a page, favorites, recents, the trash) and the actions that change them.
 *
 * Actions edit the cache first and go through the workspace's outbox
 * (KN-3); the frame's outbox settles the one list or page an answer concerns,
 * or rolls the change back if the server says no. Nothing refetches the
 * whole tree.
 */

const PAGE_SIZE = 100;

type ChildrenData = InfiniteData<PagesPage, string | undefined>;

interface ErrorLike {
  code?: string;
  message?: string;
}

// --- Queries ---------------------------------------------------------------

/** One parent's children, in order, paged by 100. Null: the top level of `teamspaceId`'s section, or the workspace's own (KT-3). */
export function useChildren(orgId: string, parentId: string | null, opts: { teamspaceId?: string | null } = {}) {
  const teamspaceId = parentId ? null : (opts.teamspaceId ?? null);
  const { client } = useSession();
  const q = useInfiniteQuery<PagesPage, ErrorLike, ChildrenData, QueryKey, string | undefined>({
    queryKey: qk.pageChildren(orgId, parentId, teamspaceId),
    queryFn: ({ pageParam }) => {
      // KG-33: without the meetings that are under Meetings, and with a mark on the others.
      const query: { parent: string | null; limit: number; cursor?: string; teamspace?: string; meetings: "filed" } = { parent: parentId, limit: PAGE_SIZE, meetings: "filed" };
      if (!parentId) query.teamspace = teamspaceId ?? "none";
      if (pageParam) query.cursor = pageParam;
      return client.pages.list(orgId, query);
    },
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  // The server leaves them out. This is for what is made or moved on this
  // device, and for a level kept here by a version that did not.
  const qc = useQueryClient();
  const pages = React.useMemo(
    () => flatten(q.data)?.filter((p) => !isUnfiledMeeting(p) && !(p.meeting === undefined && isUnfiled(p) && isMeetingPage(qc, orgId, p))),
    [q.data, qc, orgId],
  );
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
    // A page made on this device is asked for once the server has it (KN-3).
    queryFn: async () => {
      await awaitPageCreated(orgId, pageId);
      return client.pages.get(orgId, pageId);
    },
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

// --- The cache (lib/page-cache.ts) -------------------------------------------

export { cachedChildren, cachedTreePages, isCachedDescendant } from "@/lib/page-cache";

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

/**
 * The tree's changes. Each goes through the workspace's outbox (KN-3,
 * lib/outbox.ts), online or not: it shows in the cache at once, is stored on
 * the device, and is sent in order with the others; the frame's outbox
 * settles the answer or, on a refusal, takes the change back with one toast.
 * One path means a rename made online can never overtake the create of the
 * same page made a minute earlier offline. Only "Delete for good" is sent
 * directly: it needs the server's yes before anything is shown.
 */
export function usePageActions(orgId: string, workspaceSlug: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const { toggle } = useExpanded(orgId);

  return React.useMemo(() => {
    /** Store an op; false (and the change taken back) if the device refused to keep it. */
    const enqueue = async (op: OutboxOp, context: OutboxContext, fail: string): Promise<boolean> => {
      const outbox = outboxFor(orgId);
      try {
        if (!outbox) throw new Error("no outbox");
        await outbox.enqueue(op, context);
        return true;
      } catch {
        undoRefused(qc, orgId, [{ seq: 0, op, idempotencyKey: "", createdAt: 0, attempts: 0, lastError: null, context }]);
        toast(fail);
        return false;
      }
    };

    /** A new page's text, written to the server's document once its create has landed. */
    const writeLinesOnServer = async (id: string, lines: readonly string[]) => {
      await awaitPageCreated(orgId, id, { failOffline: true });
      const result = await appendNoteToPage(
        {
          userId: "",
          orgId,
          load: async (pageId) => (await client.pages.getDoc(orgId, pageId)).state,
          save: (pageId, update, stateVector) =>
            client.pages.saveDoc(orgId, pageId, { update, stateVector, schemaVersion: APP_SCHEMA_VERSION }),
          markUnsent: () => undefined,
          online: () => true,
        },
        id,
        lines,
      );
      if (result.status !== "sent") throw new Error("not sent");
    };

    /**
     * Create a page (inside `parentId`, or at the top level) and open it. Its
     * id is made here (KN-1), so it opens at once, online or not, with the
     * same first paragraph the server will give it. With `lines` (KP-10: a
     * note saved as a new page) the text is written into the device copy and
     * sent once the create has landed, from here or, offline, by the frame.
     */
    const create = async (
      parentId: string | null = null,
      opts: { open?: boolean; title?: string; lines?: readonly string[]; /** KT-3: at the top of this teamspace. */ teamspaceId?: string | null } = {},
    ) => {
      const id = newClientPageId();
      const title = opts.title ?? "";
      const userId = qc.getQueryData<AuthUser>(qk.profile())?.id ?? null;
      const top = parentId ? null : (opts.teamspaceId ?? null);
      const teamspaceId = parentId ? (findCached(qc, orgId, parentId)?.teamspaceId ?? null) : top;
      const page = localPageRecord({ id, orgId, parentId, title, userId, now: new Date().toISOString(), teamspaceId });
      const op: OutboxOp = { kind: "page.create", id, parentId, title, ...(top ? { teamspaceId: top } : {}) };
      applyOptimistic(qc, orgId, op, { page });
      if (parentId) toggle(parentId, true);
      // The device copy is seeded before the page opens, so it opens offline.
      const [stored, seeded] = await Promise.all([
        enqueue(op, { label: pageTitle(page) }, "Couldn't create a page"),
        userId ? seedLocalPage(userId, orgId, id, opts.lines ?? []).catch(() => false) : Promise.resolve(false),
      ]);
      if (!stored) return null;
      const lines = opts.lines ?? [];
      if (lines.length > 0) {
        if (userId && seeded) void sendUnsentPage(client, userId, orgId, id);
        // No copy could be kept on this device (no IndexedDB): the text goes
        // to the server once the page exists there, or the person is told.
        else void writeLinesOnServer(id, lines).catch(() => toast("Couldn't save the note's text. The page was made empty."));
      }
      if (opts.open !== false) router.push(pagePath(workspaceSlug, id));
      return page;
    };

    /** Show a change at once (as the title is typed); nothing is sent. */
    const preview = (id: string, patch: Partial<PublicPage>) => patchEverywhere(qc, orgId, id, patch);

    /** Rename, re-icon, or change cover: shown at once, put back if the server refuses. */
    const update = async (id: string, patch: Pick<UpdatePageRequest, "title" | "icon" | "cover">) => {
      const current = findCached(qc, orgId, id);
      const op: Extract<OutboxOp, { kind: "page.update" }> = { kind: "page.update", id };
      const before: NonNullable<OutboxContext["before"]> = {};
      if (patch.title !== undefined) {
        op.title = patch.title;
        if (current) before.title = current.title;
      }
      if (patch.icon !== undefined) {
        op.icon = patch.icon;
        if (current) before.icon = current.icon;
      }
      if (patch.cover !== undefined) {
        op.cover = patch.cover;
        if (current) before.cover = current.cover;
      }
      const label = current ? pageTitle(current) : "";
      applyOptimistic(qc, orgId, op);
      return enqueue(op, { label, before }, "Couldn't save that change");
    };

    /**
     * Move under `parentId`, after or before a sibling. Snaps back on refusal.
     * `page` when the caller has it: one from Meetings need not be in the tree.
     */
    const move = async (intent: MoveIntent, page?: PublicPage): Promise<boolean> => {
      if (page) {
        seedPageRecords(qc, orgId, [page]);
        // Its record may be from an answer that does not say so (KG-33).
        if (isMeetingPage(qc, orgId, page)) patchEverywhere(qc, orgId, page.id, { meeting: true });
      }
      const current = findCached(qc, orgId, intent.id);
      if (!current) return false;
      // The caller's is what is on screen; a kept record may be from before.
      const from = page ?? current;
      const op: Extract<OutboxOp, { kind: "page.move" }> = { kind: "page.move", id: intent.id, parentId: intent.parentId };
      if (intent.afterId !== undefined) op.afterId = intent.afterId;
      else if (intent.beforeId !== undefined) op.beforeId = intent.beforeId;
      if (intent.teamspaceId !== undefined) op.teamspaceId = intent.teamspaceId;
      if (isMeetingPage(qc, orgId, current)) op.meeting = true;
      applyOptimistic(qc, orgId, op);
      if (intent.parentId) toggle(intent.parentId, true);
      return enqueue(op, { label: pageTitle(current), before: { parentId: from.parentId, teamspaceId: from.teamspaceId ?? null } }, "Couldn't move that page");
    };

    /** To the trash, with its subtree. */
    const trash = async (page: Pick<PublicPage, "id" | "parentId"> & { title?: string }) => {
      const op: OutboxOp = { kind: "page.trash", id: page.id };
      const label = pageTitle(findCached(qc, orgId, page.id) ?? { title: page.title ?? "" });
      applyOptimistic(qc, orgId, op);
      const ok = await enqueue(op, { label }, "Couldn't move that page to the trash");
      if (ok) toast("Moved to trash");
      return ok;
    };

    const restore = async (page: Pick<PublicPage, "id" | "parentId" | "title">) => {
      const op: OutboxOp = { kind: "page.restore", id: page.id };
      applyOptimistic(qc, orgId, op);
      return enqueue(op, { label: pageTitle(page) }, "Couldn't restore that page");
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
      const op: OutboxOp = { kind: on ? "favorite.put" : "favorite.delete", id: page.id };
      applyOptimistic(qc, orgId, op, { page });
      await enqueue(op, { label: pageTitle(page) }, "Couldn't change favorites");
    };

    return { create, preview, update, move, trash, restore, purge, setFavorite };
  }, [client, qc, orgId, workspaceSlug, router, toast, toggle]);
}
