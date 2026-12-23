/**
 * The offline set (keeper-offline KN-4, design §4): which pages this device
 * keeps available offline, and the background task that keeps their
 * documents on the device.
 *
 *   the set      every page opened in the last 14 days (on this device, or
 *                anywhere as the server's recents say) and every favourite,
 *                capped at 200 pages or 50 MB of documents. Ranked:
 *                pages with unsent changes, then favourites, then the most
 *                recently opened; beyond the cap the least recently opened
 *                go. A page with unsent changes is never evicted, and a page
 *                open in an editor is left alone.
 *   fetching     while online and idle, one document at a time: those the
 *                device lacks, and those whose page changed since (its
 *                `updatedAt`). Paused when offline, on `saveData`, and for
 *                `Retry-After` on a 429. A page the server says is gone or
 *                not the person's leaves the set and the device.
 *
 * Plain TypeScript: the store, the API, the clock, idleness and the network
 * state are injected; tests drive it with fake timers.
 */

import { isNetworkError } from "./doc-sync";
import type { OfflineSetEntry, OfflineStore } from "./offline-store";

export const OFFLINE_SET_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export const OFFLINE_SET_MAX_PAGES = 200;
export const OFFLINE_SET_MAX_BYTES = 50 * 1024 * 1024;

/** A page the server lists for the person (recents carry a visit time). */
export interface CandidatePage {
  pageId: string;
  updatedAt: string;
  /** From the server's recents: when the person last opened it anywhere (ms). */
  visitedAt?: number;
}

export interface SelectionInput {
  now: number;
  /** What the device keeps now. */
  entries: readonly OfflineSetEntry[];
  recents: readonly CandidatePage[];
  favorites: readonly CandidatePage[];
  /** Pages whose device copy holds changes the server has not acknowledged. */
  unsent: ReadonlySet<string>;
  /** Pages open in an editor in this tab. */
  open?: ReadonlySet<string>;
  maxPages?: number;
  maxBytes?: number;
  windowMs?: number;
}

export interface Selection {
  /** The set, best first. */
  keep: string[];
  /** Entries to remove, their documents with them. */
  evict: string[];
}

interface Ranked {
  pageId: string;
  unsent: boolean;
  favorite: boolean;
  lastOpened: number;
  bytes: number;
}

/** Which pages the device keeps, and which it lets go. */
export function selectOfflineSet(input: SelectionInput): Selection {
  const maxPages = input.maxPages ?? OFFLINE_SET_MAX_PAGES;
  const maxBytes = input.maxBytes ?? OFFLINE_SET_MAX_BYTES;
  const since = input.now - (input.windowMs ?? OFFLINE_SET_WINDOW_MS);
  const open = input.open ?? new Set<string>();
  const byId = new Map(input.entries.map((e) => [e.pageId, e]));
  const favorites = new Set(input.favorites.map((f) => f.pageId));
  const visited = new Map<string, number>();
  for (const r of input.recents) {
    if (r.visitedAt !== undefined) visited.set(r.pageId, Math.max(visited.get(r.pageId) ?? 0, r.visitedAt));
  }

  const ids = new Set<string>([...byId.keys(), ...favorites, ...visited.keys(), ...input.unsent]);
  const ranked: Ranked[] = [];
  for (const pageId of ids) {
    const lastOpened = Math.max(byId.get(pageId)?.openedAt ?? 0, visited.get(pageId) ?? 0);
    const unsent = input.unsent.has(pageId);
    const favorite = favorites.has(pageId);
    if (!unsent && !favorite && lastOpened < since) continue;
    ranked.push({ pageId, unsent, favorite, lastOpened, bytes: byId.get(pageId)?.bytes ?? 0 });
  }
  ranked.sort(
    (a, b) =>
      Number(b.unsent) - Number(a.unsent) ||
      Number(b.favorite) - Number(a.favorite) ||
      b.lastOpened - a.lastOpened ||
      (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0),
  );

  const keep: string[] = [];
  let bytes = 0;
  for (const r of ranked) {
    const fits = keep.length < maxPages && bytes + r.bytes <= maxBytes;
    if (r.unsent || open.has(r.pageId) || fits) {
      keep.push(r.pageId);
      bytes += r.bytes;
    }
  }
  const kept = new Set(keep);
  const evict = input.entries
    .map((e) => e.pageId)
    .filter((id) => !kept.has(id) && !input.unsent.has(id) && !open.has(id));
  return { keep, evict };
}

/** Of the pages kept, those whose document should be fetched now, in order. */
export function docsToFetch(args: {
  keep: readonly string[];
  entries: readonly OfflineSetEntry[];
  /** The page records' `updatedAt`, as the server listed them. */
  updatedAt: ReadonlyMap<string, string>;
  unsent: ReadonlySet<string>;
  open?: ReadonlySet<string>;
}): string[] {
  const byId = new Map(args.entries.map((e) => [e.pageId, e]));
  return args.keep.filter((id) => {
    if (args.unsent.has(id) || args.open?.has(id)) return false;
    const e = byId.get(id);
    if (!e || !e.held || e.syncedAt === null) return true;
    const now = args.updatedAt.get(id);
    return now !== undefined && (e.pageUpdatedAt === null || now > e.pageUpdatedAt);
  });
}

// --- The background task --------------------------------------------------------

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface OfflineSetDeps {
  store: OfflineStore;
  /** The server's recents (with visit times) and favourites. Throws what the API threw. */
  candidates(): Promise<{ recents: CandidatePage[]; favorites: CandidatePage[] }>;
  /** Fetch a page's document onto the device; resolves with its size. Throws what the API threw. */
  fetchDoc(pageId: string): Promise<{ bytes: number }>;
  /** Delete a page's device copy. */
  deleteDoc(pageId: string): Promise<void>;
  unsent(): ReadonlySet<string>;
  open(): ReadonlySet<string>;
  online(): boolean;
  /** `navigator.connection.saveData`. */
  saveData(): boolean;
  /** Resolves when the browser is idle (requestIdleCallback). */
  whenIdle(): Promise<void>;
  now(): number;
  timers?: Timers;
  /** After the app has settled: the first run waits this long. */
  settleMs?: number;
  /** And runs again this often. */
  intervalMs?: number;
  /** The set changed (a document arrived or left). */
  onChange?: () => void;
  maxPages?: number;
  maxBytes?: number;
}

export type RunOutcome = "done" | "paused" | "rate-limited" | "disposed" | "busy";

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function retryAfterMs(err: unknown): number {
  const s = (err as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
  return typeof s === "number" && s > 0 ? s * 1000 : 60_000;
}

export class OfflineSetRunner {
  private timer: unknown = null;
  private running = false;
  private disposed = false;
  private readonly timers: Timers;

  constructor(private readonly deps: OfflineSetDeps) {
    this.timers = deps.timers ?? {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    };
  }

  /** Run once the app has settled, then every interval. */
  start(): void {
    this.schedule(this.deps.settleMs ?? 5_000);
  }

  /** Something changed (back online, a favourite added): run soon. */
  poke(): void {
    if (this.disposed || this.running) return;
    this.schedule(this.deps.settleMs ?? 5_000);
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private clear(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    if (this.disposed) return;
    this.clear();
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.runOnce().then((outcome) => {
        if (outcome === "disposed" || outcome === "busy" || outcome === "rate-limited") return;
        this.schedule(this.deps.intervalMs ?? 10 * 60_000);
      });
    }, ms);
  }

  private stopped(): boolean {
    return this.disposed || !this.deps.online() || this.deps.saveData();
  }

  private async select(recents: CandidatePage[], favorites: CandidatePage[]) {
    const entries = await this.deps.store.listEntries();
    const unsent = this.deps.unsent();
    const open = this.deps.open();
    const selection = selectOfflineSet({
      now: this.deps.now(),
      entries,
      recents,
      favorites,
      unsent,
      open,
      ...(this.deps.maxPages !== undefined ? { maxPages: this.deps.maxPages } : {}),
      ...(this.deps.maxBytes !== undefined ? { maxBytes: this.deps.maxBytes } : {}),
    });
    return { entries, unsent, open, selection };
  }

  private async evict(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      if (this.deps.unsent().has(id) || this.deps.open().has(id)) continue;
      await this.deps.deleteDoc(id);
      await this.deps.store.deleteEntry(id);
    }
    if (ids.length > 0) this.deps.onChange?.();
  }

  /** One pass: select, evict, fetch what is missing or stale, evict beyond the cap. */
  async runOnce(): Promise<RunOutcome> {
    if (this.running) return "busy";
    if (this.stopped()) return this.disposed ? "disposed" : "paused";
    this.running = true;
    try {
      let lists: { recents: CandidatePage[]; favorites: CandidatePage[] };
      try {
        lists = await this.deps.candidates();
      } catch (err) {
        if (errorCode(err) === "rate_limited") {
          this.schedule(retryAfterMs(err));
          return "rate-limited";
        }
        return "paused";
      }
      const updatedAt = new Map<string, string>();
      for (const p of [...lists.recents, ...lists.favorites]) updatedAt.set(p.pageId, p.updatedAt);

      const first = await this.select(lists.recents, lists.favorites);
      await this.evict(first.selection.evict);
      const fetchList = docsToFetch({
        keep: first.selection.keep,
        entries: first.entries,
        updatedAt,
        unsent: first.unsent,
        open: first.open,
      });

      for (const pageId of fetchList) {
        await this.deps.whenIdle();
        if (this.stopped()) return this.disposed ? "disposed" : "paused";
        if (this.deps.unsent().has(pageId) || this.deps.open().has(pageId)) continue;
        try {
          const { bytes } = await this.deps.fetchDoc(pageId);
          const cur = await this.deps.store.getEntry(pageId);
          await this.deps.store.putEntry({
            pageId,
            openedAt: cur?.openedAt ?? null,
            held: true,
            bytes,
            syncedAt: this.deps.now(),
            pageUpdatedAt: updatedAt.get(pageId) ?? cur?.pageUpdatedAt ?? null,
          });
          this.deps.onChange?.();
        } catch (err) {
          if (isNetworkError(err)) return "paused";
          const code = errorCode(err);
          if (code === "rate_limited") {
            this.schedule(retryAfterMs(err));
            return "rate-limited";
          }
          if (code === "unauthenticated") return "paused";
          if (code === "not_found" || code === "forbidden") {
            // Gone or not the person's: access stays on the server (design §5).
            await this.evict([pageId]);
          }
          // Anything else: try this page again on the next pass.
        }
      }

      // The sizes are known now: let go of what no longer fits.
      const second = await this.select(lists.recents, lists.favorites);
      await this.evict(second.selection.evict);
      return "done";
    } finally {
      this.running = false;
    }
  }
}

/** `requestIdleCallback`, or a short timeout where it is missing (Safari). */
export function browserWhenIdle(timeoutMs = 2_000): Promise<void> {
  return new Promise((resolve) => {
    const w = globalThis as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => unknown;
    };
    if (typeof w.requestIdleCallback === "function") w.requestIdleCallback(() => resolve(), { timeout: timeoutMs });
    else globalThis.setTimeout(resolve, 200);
  });
}

/** Whether the browser asks to save data (battery or data saver). */
export function browserSaveData(): boolean {
  const c = (globalThis.navigator as unknown as { connection?: { saveData?: boolean } } | undefined)?.connection;
  return c?.saveData === true;
}
