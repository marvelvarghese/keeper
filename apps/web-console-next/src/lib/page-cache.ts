/**
 * The pages part of the TanStack Query cache, edited by hand: the optimistic
 * side of every tree change (keeper-offline KN-3). The outbox (outbox.ts)
 * stores and sends an op; this module shows it at once, keeps showing it
 * after a refetch while it is still waiting, settles it with the server's
 * answer, and takes it back when the server refuses it.
 *
 * No React: it takes a `QueryClient`, so tests drive it with
 * `@tanstack/query-core`.
 */

import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import type { PagesPage } from "@saas/sdk";
import type { GetPageResponse, PublicFavorite, PublicPage, PublicRecent } from "@saas/contracts/pages";
import { insertSibling, patchInList, removeFromList, settleInList, sortSiblings } from "./page-tree";
import { patchRowLists, rowsKey } from "./database-row";
import { qk } from "./query-keys";
import { isMeetingPage } from "./meetings/filing";
import { meetingRefusalMessage } from "./meetings/offline-meeting";
import { isMeetingOp, type OutboxContext, type OutboxEntry, type OutboxOp, type OutboxResult, type PageOutboxOp } from "./outbox";

export type ChildrenData = InfiniteData<PagesPage, string | undefined>;

export function flatten(data: ChildrenData | undefined): PublicPage[] | undefined {
  return data ? data.pages.flatMap((p) => p.pages) : undefined;
}

/** A parent's loaded children, when they are in the cache. */
export function cachedChildren(qc: QueryClient, orgId: string, parentId: string | null, teamspaceId: string | null = null): PublicPage[] | undefined {
  return flatten(qc.getQueryData<ChildrenData>(qk.pageChildren(orgId, parentId, teamspaceId)));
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
export function editChildren(
  qc: QueryClient,
  orgId: string,
  parentId: string | null,
  edit: (list: PublicPage[]) => PublicPage[],
  /** At the top level, whose (KT-3); unused under a parent. */
  teamspaceId: string | null = null,
): void {
  editChildrenAt(qc, qk.pageChildren(orgId, parentId, teamspaceId), edit);
}

function editChildrenAt(qc: QueryClient, key: QueryKey, edit: (list: PublicPage[]) => PublicPage[]): void {
  qc.setQueryData<ChildrenData>(key, (data) => {
    if (!data) return data;
    const list = edit(flatten(data) ?? []);
    const last = data.pages[data.pages.length - 1];
    // Collapsed into one page that keeps the last cursor, so "load more"
    // continues from where the server left off.
    return { pages: [{ pages: list, nextCursor: last?.nextCursor ?? null }], pageParams: [data.pageParams[0]] };
  });
}

/** Change a page wherever it is shown: tree, page, breadcrumbs, favorites, recents. */
export function patchEverywhere(qc: QueryClient, orgId: string, id: string, patch: Partial<PublicPage>): void {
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
  const row = {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
    ...(patch.cover !== undefined ? { cover: patch.cover } : {}),
  };
  if (Object.keys(row).length > 0) patchRowLists(qc, orgId, id, row);
}

/** Everything cached about this workspace's pages, to put back on failure. */
export function snapshot(qc: QueryClient, orgId: string): () => void {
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

export function findCached(qc: QueryClient, orgId: string, id: string): PublicPage | undefined {
  return (
    cachedTreePages(qc, orgId).find((p) => p.id === id) ??
    qc.getQueryData<GetPageResponse>(qk.page(orgId, id))?.page ??
    qc.getQueryData<PublicFavorite[]>(qk.favorites(orgId))?.find((f) => f.page.id === id)?.page ??
    qc.getQueryData<PublicRecent[]>(qk.recents(orgId))?.find((r) => r.page.id === id)?.page
  );
}

/** The breadcrumb of a page under `parentId`, from what the cache knows. */
function crumbsUnder(qc: QueryClient, orgId: string, parentId: string | null): GetPageResponse["breadcrumb"] {
  if (!parentId) return [];
  const parent = qc.getQueryData<GetPageResponse>(qk.page(orgId, parentId));
  if (parent) return [...parent.breadcrumb, { id: parent.page.id, title: parent.page.title, icon: parent.page.icon }];
  const cached = findCached(qc, orgId, parentId);
  return cached ? [{ id: cached.id, title: cached.title, icon: cached.icon }] : [];
}

/**
 * A page's breadcrumb from records already known (the tree, lists): its
 * ancestors outermost first, or null when a link in the chain is missing.
 */
export function breadcrumbFrom(
  page: PublicPage,
  byId: ReadonlyMap<string, PublicPage>,
): GetPageResponse["breadcrumb"] | null {
  const crumbs: GetPageResponse["breadcrumb"] = [];
  let parentId = page.parentId;
  for (let i = 0; parentId && i < 100; i++) {
    const parent = byId.get(parentId);
    if (!parent) return null;
    crumbs.unshift({ id: parent.id, title: parent.title, icon: parent.icon });
    parentId = parent.parentId;
  }
  return crumbs;
}

/**
 * Keep the records of the offline set's pages (KN-4) without asking the
 * server for them: `GET …/pages/{id}` counts as a visit (recents), so the
 * record is built from the lists the server already sent, with the
 * breadcrumb from what the cache knows (empty when the chain is not known).
 * Written as stale (`updatedAt` 0), so opening the page online asks the
 * server at once, which also records the visit. A page the cache already
 * holds is left as it is.
 */
export function seedPageRecords(qc: QueryClient, orgId: string, pages: readonly PublicPage[]): number {
  const byId = new Map<string, PublicPage>();
  for (const p of cachedTreePages(qc, orgId)) byId.set(p.id, p);
  for (const p of pages) byId.set(p.id, p);
  let seeded = 0;
  for (const page of pages) {
    if (page.trashedAt || qc.getQueryData(qk.page(orgId, page.id))) continue;
    const parent = page.parentId ? qc.getQueryData<GetPageResponse>(qk.page(orgId, page.parentId)) : undefined;
    const breadcrumb = parent
      ? [...parent.breadcrumb, { id: parent.page.id, title: parent.page.title, icon: parent.page.icon }]
      : (breadcrumbFrom(page, byId) ?? []);
    qc.setQueryData<GetPageResponse>(qk.page(orgId, page.id), { page, breadcrumb }, { updatedAt: 0 });
    seeded++;
  }
  return seeded;
}

/**
 * The record of a page made on this device, until the server's arrives.
 * `position` sorts after any real one ("￿"); the server's answer replaces it.
 */
export function localPageRecord(args: {
  id: string;
  orgId: string;
  parentId: string | null;
  title: string;
  userId: string | null;
  now: string;
  teamspaceId?: string | null;
  /** KG-33: a meeting is made on it next. */
  meeting?: boolean;
}): PublicPage {
  return {
    ...(args.meeting ? { meeting: true as const } : {}),
    teamspaceId: args.teamspaceId ?? null,
    id: args.id,
    orgId: args.orgId,
    parentId: args.parentId,
    kind: "page",
    databaseId: null,
    title: args.title,
    icon: null,
    cover: null,
    position: "￿",
    createdBy: args.userId ?? "",
    updatedBy: args.userId ?? "",
    createdAt: args.now,
    updatedAt: args.now,
    trashedAt: null,
    trashedRoot: null,
    hasChildren: false,
  };
}

/** The section a page is in once it is under `parentId`: the parent's, as far as the cache knows (KT-3). */
function sectionUnder(qc: QueryClient, orgId: string, parentId: string | null, top: string | null): string | null {
  return parentId ? (findCached(qc, orgId, parentId)?.teamspaceId ?? null) : top;
}

/** A page went to another section: so did every page under it that the cache holds. */
function patchSection(qc: QueryClient, orgId: string, id: string, teamspaceId: string | null): void {
  const queue = [id];
  const seen = new Set<string>();
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const page = findCached(qc, orgId, next);
    if (page && (page.teamspaceId ?? null) !== teamspaceId) patchEverywhere(qc, orgId, next, { teamspaceId });
    for (const child of cachedChildren(qc, orgId, next) ?? []) queue.push(child.id);
  }
}

/**
 * Remove a page from every children list it is in (but the `keep` list, when
 * given: a `qk.pageChildren` key); the parents it left.
 */
function removeFromTree(qc: QueryClient, orgId: string, id: string, keep?: QueryKey): (string | null)[] {
  const left: (string | null)[] = [];
  for (const [key, data] of qc.getQueriesData<ChildrenData>({ queryKey: [...qk.pages(orgId), "children"] })) {
    const list = key[3] as string;
    const parent = list === "root" || list.startsWith("root:") ? null : list;
    if (keep !== undefined && list === keep[3]) continue;
    if (!data || !flatten(data)?.some((p) => p.id === id)) continue;
    editChildrenAt(qc, key, (list) => removeFromList(list, id));
    left.push(parent);
  }
  return left;
}

/**
 * A parent the cache knows has no children gets an empty list, so a page
 * put under it offline shows there; a parent whose children were never
 * loaded is left to load them.
 */
function knownEmptyList(qc: QueryClient, orgId: string, parentId: string | null): void {
  if (!parentId || qc.getQueryData(qk.pageChildren(orgId, parentId))) return;
  if (findCached(qc, orgId, parentId)?.hasChildren !== false) return;
  qc.setQueryData<ChildrenData>(qk.pageChildren(orgId, parentId), { pages: [{ pages: [], nextCursor: null }], pageParams: [undefined] });
}

function noteEmptied(qc: QueryClient, orgId: string, parents: readonly (string | null)[]): void {
  for (const parentId of parents) {
    if (!parentId) continue;
    const rest = cachedChildren(qc, orgId, parentId);
    if (rest && rest.length === 0) patchEverywhere(qc, orgId, parentId, { hasChildren: false });
  }
}

/**
 * Show an op in the cache. Idempotent: applied again after a refetch (the
 * server's list does not hold it yet), it leaves the same picture. `page` is
 * the record of a page created by the op (`page.create`), and for a
 * favourite the page being starred.
 */
export function applyOptimistic(
  qc: QueryClient,
  orgId: string,
  op: OutboxOp,
  extra: { page?: PublicPage } = {},
): void {
  switch (op.kind) {
    // KG-33: until the server has the meeting, its page comes back from there
    // as an ordinary one; the tree is told that it is not.
    case "meeting.create": {
      patchEverywhere(qc, orgId, op.pageId, { meeting: true });
      return;
    }
    case "page.create": {
      const section = sectionUnder(qc, orgId, op.parentId, op.teamspaceId ?? null);
      const page =
        findCached(qc, orgId, op.id) ??
        extra.page ??
        localPageRecord({ id: op.id, orgId, parentId: op.parentId, title: op.title, userId: null, now: new Date().toISOString(), teamspaceId: section, ...(op.meeting ? { meeting: true } : {}) });
      knownEmptyList(qc, orgId, op.parentId);
      editChildren(qc, orgId, op.parentId, (list) =>
        list.some((p) => p.id === op.id) ? list : insertSibling(list, page, op.afterId !== undefined ? { afterId: op.afterId } : {}),
        section,
      );
      // A new page has no children: its (empty) list is known without asking,
      // so a sub-page made offline shows under it at once.
      if (!qc.getQueryData(qk.pageChildren(orgId, op.id))) {
        qc.setQueryData<ChildrenData>(qk.pageChildren(orgId, op.id), {
          pages: [{ pages: [], nextCursor: null }],
          pageParams: [undefined],
        });
      }
      if (!qc.getQueryData(qk.page(orgId, op.id))) {
        qc.setQueryData<GetPageResponse>(qk.page(orgId, op.id), { page, breadcrumb: crumbsUnder(qc, orgId, op.parentId) });
      }
      if (op.parentId) patchEverywhere(qc, orgId, op.parentId, { hasChildren: true });
      return;
    }
    case "page.update": {
      const patch: Partial<PublicPage> = {};
      if (op.title !== undefined) patch.title = op.title;
      if (op.icon !== undefined) patch.icon = op.icon;
      if (op.cover !== undefined) patch.cover = op.cover;
      patchEverywhere(qc, orgId, op.id, patch);
      return;
    }
    case "page.move": {
      const current = findCached(qc, orgId, op.id);
      if (!current) return;
      const section = sectionUnder(qc, orgId, op.parentId, op.teamspaceId !== undefined ? op.teamspaceId : (current.teamspaceId ?? null));
      // A record asked for since does not say that it holds a meeting (KG-33).
      const meeting = op.meeting === true || isMeetingPage(qc, orgId, current);
      const moved: PublicPage = { ...current, parentId: op.parentId, teamspaceId: section, ...(meeting ? { meeting } : {}) };
      // Out of every other list (a re-laid create may have put it back in
      // its first parent's), into the new parent's unless already there.
      const left = removeFromTree(qc, orgId, op.id, qk.pageChildren(orgId, op.parentId, section));
      const placement = op.afterId !== undefined ? { afterId: op.afterId } : op.beforeId !== undefined ? { beforeId: op.beforeId } : {};
      knownEmptyList(qc, orgId, op.parentId);
      editChildren(qc, orgId, op.parentId, (list) =>
        list.some((p) => p.id === op.id) ? list : insertSibling(list, moved, placement),
        section,
      );
      patchEverywhere(qc, orgId, op.id, { parentId: op.parentId, ...(meeting ? { meeting } : {}) });
      patchSection(qc, orgId, op.id, section);
      noteEmptied(
        qc,
        orgId,
        left.filter((p) => p !== op.parentId),
      );
      if (op.parentId) patchEverywhere(qc, orgId, op.parentId, { hasChildren: true });
      return;
    }
    case "page.trash": {
      const left = removeFromTree(qc, orgId, op.id);
      noteEmptied(qc, orgId, left);
      qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) => list?.filter((f) => f.page.id !== op.id));
      patchRowLists(qc, orgId, op.id, null);
      return;
    }
    case "page.restore": {
      qc.setQueryData<ChildrenData>(qk.trash(orgId), (data) =>
        data ? { ...data, pages: data.pages.map((p) => ({ ...p, pages: removeFromList(p.pages, op.id) })) } : data,
      );
      return;
    }
    case "favorite.put": {
      const page = extra.page ?? findCached(qc, orgId, op.id);
      if (!page) return;
      qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) =>
        (list ?? []).some((f) => f.page.id === op.id)
          ? list
          : [...(list ?? []), { page, position: "￿", createdAt: new Date(0).toISOString() }],
      );
      return;
    }
    case "favorite.delete": {
      qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) => list?.filter((f) => f.page.id !== op.id));
      return;
    }
  }
}

/** Re-show every op still waiting, in order (after a refetch or a restore from disk). */
export function reapplyPending(qc: QueryClient, orgId: string, entries: readonly OutboxEntry[]): void {
  for (const e of entries) applyOptimistic(qc, orgId, e.op);
}

/** Bring the cache in line with the server's answer to an op. */
export function settleApplied(qc: QueryClient, orgId: string, op: OutboxOp, result: OutboxResult): void {
  const answered = "page" in result ? result.page : null;
  // An answer about one page does not say whether it holds a meeting (KG-33).
  const known = answered && (((op.kind === "page.create" || op.kind === "page.move") && op.meeting) || findCached(qc, orgId, answered.id)?.meeting || isMeetingPage(qc, orgId, answered));
  const page: PublicPage | null = answered && known ? { ...answered, meeting: true } : answered;
  switch (op.kind) {
    case "page.create":
    case "page.move": {
      if (!page) return;
      // Where the server put it, and nowhere else.
      const section = page.teamspaceId ?? null;
      noteEmptied(qc, orgId, removeFromTree(qc, orgId, page.id, qk.pageChildren(orgId, page.parentId, section)));
      editChildren(
        qc,
        orgId,
        page.parentId,
        (list) => (list.some((p) => p.id === page.id) ? settleInList(list, page) : sortSiblings([...list, page])),
        section,
      );
      if (op.kind === "page.move") patchSection(qc, orgId, page.id, section);
      qc.setQueryData<GetPageResponse>(qk.page(orgId, page.id), (data) => (data ? { ...data, page: { ...data.page, ...page } } : data));
      // A move changes the breadcrumbs of the page and its descendants.
      if (op.kind === "page.move") {
        void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "page"] });
        // All pages names the section it is in.
        void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "library"] });
      }
      return;
    }
    case "page.update": {
      if (!page) return;
      patchEverywhere(qc, orgId, page.id, { title: page.title, icon: page.icon, cover: page.cover, updatedAt: page.updatedAt });
      return;
    }
    case "page.trash":
    case "page.restore": {
      if (op.kind === "page.restore" && page?.parentId) patchEverywhere(qc, orgId, page.parentId, { hasChildren: true });
      if (op.kind === "page.restore" && page) void qc.invalidateQueries({ queryKey: qk.pageChildren(orgId, page.parentId, page.teamspaceId ?? null) });
      void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "page"] });
      void qc.invalidateQueries({ queryKey: qk.trash(orgId) });
      void qc.invalidateQueries({ queryKey: qk.favorites(orgId) });
      void qc.invalidateQueries({ queryKey: qk.recents(orgId) });
      // Back among the rows, where it was one.
      if (op.kind === "page.restore") void qc.invalidateQueries({ queryKey: rowsKey(orgId) });
      // All pages too, and only now: asked as soon as Undo was pressed, the
      // answer could be from before the page was back, and it stayed away.
      void qc.invalidateQueries({ queryKey: [...qk.pages(orgId), "library"] });
      return;
    }
    case "favorite.put": {
      if (!("favorite" in result)) return;
      const favorite = result.favorite;
      qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) => list?.map((f) => (f.page.id === op.id ? favorite : f)));
      return;
    }
    case "favorite.delete":
      return;
  }
}

/**
 * Take back what refused ops showed: a page made on this device leaves the
 * tree and its record goes; a rename gets its old values back; a move, a
 * trash, a restore and a favourite go back to the server's word (refetched).
 * Ops still waiting are shown again over whatever is refetched.
 */
export function undoRefused(qc: QueryClient, orgId: string, refused: readonly OutboxEntry[]): void {
  for (const { op, context } of [...refused].reverse()) {
    switch (op.kind) {
      case "page.create": {
        const left = removeFromTree(qc, orgId, op.id);
        noteEmptied(qc, orgId, left);
        qc.removeQueries({ queryKey: qk.page(orgId, op.id), exact: true });
        qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) => list?.filter((f) => f.page.id !== op.id));
        qc.setQueryData<PublicRecent[]>(qk.recents(orgId), (list) => list?.filter((r) => r.page.id !== op.id));
        break;
      }
      case "page.update": {
        const before = beforeOf(context);
        if (before) patchEverywhere(qc, orgId, op.id, before);
        break;
      }
      case "page.move": {
        const from = context.before?.parentId;
        if (from !== undefined) {
          const current = findCached(qc, orgId, op.id);
          if (current) {
            const section = context.before?.teamspaceId !== undefined ? context.before.teamspaceId : (current.teamspaceId ?? null);
            removeFromTree(qc, orgId, op.id);
            editChildren(qc, orgId, from, (list) => insertSibling(list, { ...current, parentId: from, teamspaceId: section }), section);
            patchEverywhere(qc, orgId, op.id, { parentId: from });
            patchSection(qc, orgId, op.id, section);
          }
        }
        break;
      }
      case "favorite.put":
        qc.setQueryData<PublicFavorite[]>(qk.favorites(orgId), (list) => list?.filter((f) => f.page.id !== op.id));
        break;
      case "page.trash":
        void qc.invalidateQueries({ queryKey: rowsKey(orgId) });
        break;
      default:
        break;
    }
  }
  // The server's word on everything else; what still waits is laid over it.
  void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
}

function beforeOf(context: OutboxContext): Partial<PublicPage> | null {
  const b = context.before;
  if (!b) return null;
  const patch: Partial<PublicPage> = {};
  if (b.title !== undefined) patch.title = b.title;
  if (b.icon !== undefined) patch.icon = b.icon;
  if (b.cover !== undefined) patch.cover = b.cover;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** KG-33: the server took a meeting, or refused it: its page leaves the tree's top, or is an ordinary page there. */
export function settleMeetingPage(qc: QueryClient, orgId: string, pageId: string, made: boolean): void {
  patchEverywhere(qc, orgId, pageId, { meeting: made });
  // An answer on its way may be from before.
  void qc.invalidateQueries({ queryKey: qk.pageChildren(orgId, null) });
}

/** The one line a refusal says: "Couldn't move 'Trip plan'". */
export function refusalMessage(failed: OutboxEntry, dropped: readonly OutboxEntry[], error?: unknown): string {
  // KG-10: a meeting's op says it in the meeting's words.
  if (isMeetingOp(failed.op)) return meetingRefusalMessage(failed, dropped, error);
  const name = failed.context.label?.trim() ? `'${failed.context.label.trim()}'` : "a page";
  const what: Record<PageOutboxOp["kind"], string> = {
    "page.create": `Couldn't create ${name}`,
    "page.update": `Couldn't change ${name}`,
    "page.move": `Couldn't move ${name}`,
    "page.trash": `Couldn't move ${name} to the trash`,
    "page.restore": `Couldn't restore ${name}`,
    "favorite.put": `Couldn't add ${name} to favorites`,
    "favorite.delete": `Couldn't remove ${name} from favorites`,
  };
  let line = what[failed.op.kind];
  if (failed.op.kind === "page.update" && failed.op.title !== undefined && failed.op.icon === undefined && failed.op.cover === undefined) {
    line = `Couldn't rename ${name}`;
  }
  if (dropped.length === 1) line += " or 1 change after it";
  else if (dropped.length > 1) line += ` or ${dropped.length} changes after it`;
  return line;
}
