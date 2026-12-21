/**
 * A tab that was open before a deploy reloads into the new build when a
 * chunk it asks for is gone (KP-22).
 *
 * The old build's chunk list names files the deploy removed: the next
 * client-side navigation to a screen whose chunk this tab never fetched asks
 * for `/_next/static/chunks/<id>-<hash>.js`, the server answers 404, webpack
 * throws `ChunkLoadError` and the error boundary said "Something went wrong"
 * until the member reloaded. Now the boundary reloads once, by itself.
 *
 * The reload must land on the new build. A service worker of the old build
 * would answer an app address from its page cache, the old document naming
 * the old chunks again, so a new worker that is installed and waiting is
 * switched in first (the same `SKIP_WAITING` the "A new version … is ready"
 * toast posts, src/lib/sw-update.ts) and the page reloads once it controls.
 *
 * Reload loops: the time of the reload is kept in sessionStorage (one tab);
 * a second chunk failure within RELOAD_GUARD_MS of it shows the error screen
 * instead of reloading again. A deploy later in the day recovers again.
 *
 * Plain objects in, so the tests drive it without a DOM.
 */

import { SKIP_WAITING, type ContainerLike, type RegistrationLike } from "./sw-update";

export const RELOAD_KEY = "keeper:chunk-reload-at";
/** A chunk failure this soon after the last reload is not retried. */
export const RELOAD_GUARD_MS = 60_000;
/** How long to wait for a waiting worker to take control before reloading anyway. */
export const SWITCH_TIMEOUT_MS = 3_000;

/** sessionStorage, the part used here. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Whether an error is a script or style chunk that failed to load: webpack's
 * `ChunkLoadError` ("Loading chunk 3869 failed.", "Loading CSS chunk … failed")
 * and the browsers' messages for a dynamic `import()` that failed.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === "ChunkLoadError") return true;
  if (typeof message !== "string") return false;
  return (
    /Loading (CSS )?chunk [\w-]+ failed/i.test(message) ||
    /Failed to fetch dynamically imported module/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message)
  );
}

export type Recovery = "reload" | "gave-up" | "not-chunk-error";

/**
 * What the boundary does with `error`. "reload" records the time, so the
 * caller must reload now; "gave-up" means this tab reloaded for a chunk a
 * moment ago and the new build failed too: show the error screen.
 */
export function decideRecovery(error: unknown, storage: StorageLike | null, now: number): Recovery {
  if (!isChunkLoadError(error)) return "not-chunk-error";
  // No storage (a refused sessionStorage): no guard, so no reload.
  if (!storage) return "gave-up";
  let last = Number.NaN;
  try {
    last = Number(storage.getItem(RELOAD_KEY));
  } catch {
    return "gave-up";
  }
  if (Number.isFinite(last) && last > 0 && now - last >= 0 && now - last < RELOAD_GUARD_MS) return "gave-up";
  try {
    storage.setItem(RELOAD_KEY, String(now));
  } catch {
    return "gave-up";
  }
  return "reload";
}

export interface ReloadDeps {
  /** navigator.serviceWorker, or null where there is none. */
  container: ContainerLike | null;
  /** The page's registration, or null (no worker registered). */
  registration: Pick<RegistrationLike, "waiting"> | null;
  reload: () => void;
  setTimer: (fn: () => void, ms: number) => unknown;
}

/**
 * Reload into the new build: switch a waiting worker in first and reload when
 * it controls (or after SWITCH_TIMEOUT_MS), else reload now. Reloads once.
 * Returns what it did, for the tests.
 */
export function reloadIntoNewBuild(deps: ReloadDeps): "skip-waiting" | "reloaded" {
  let done = false;
  const reloadOnce = () => {
    if (done) return;
    done = true;
    deps.reload();
  };
  const waiting = deps.registration?.waiting ?? null;
  if (!deps.container || !waiting) {
    reloadOnce();
    return "reloaded";
  }
  deps.container.addEventListener("controllerchange", reloadOnce);
  deps.setTimer(reloadOnce, SWITCH_TIMEOUT_MS);
  waiting.postMessage(SKIP_WAITING);
  return "skip-waiting";
}

/** The browser's wiring of the two above, for the error boundaries. */
export async function recoverInBrowser(error: unknown): Promise<Recovery> {
  let storage: StorageLike | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const decision = decideRecovery(error, storage, Date.now());
  if (decision !== "reload") return decision;
  let container: ContainerLike | null = null;
  let registration: Pick<RegistrationLike, "waiting"> | null = null;
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    container = navigator.serviceWorker;
    registration = (await navigator.serviceWorker.getRegistration().catch(() => undefined)) ?? null;
  }
  reloadIntoNewBuild({
    container,
    registration,
    reload: () => window.location.reload(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
  });
  return decision;
}
