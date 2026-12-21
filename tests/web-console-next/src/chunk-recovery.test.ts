import {
  RELOAD_GUARD_MS,
  RELOAD_KEY,
  SWITCH_TIMEOUT_MS,
  decideRecovery,
  isChunkLoadError,
  reloadIntoNewBuild,
  type StorageLike,
} from "@web-console-next/lib/chunk-recovery";
import { SKIP_WAITING, type ContainerLike, type WorkerLike } from "@web-console-next/lib/sw-update";

// KP-22: a tab open across a deploy asks for a chunk the deploy removed; the
// error boundary reloads it into the new build once, never in a loop.

function chunkError(id = "3869"): Error {
  const e = new Error(`Loading chunk ${id} failed.\n(error: https://x/_next/static/chunks/${id}-abc.js)`);
  e.name = "ChunkLoadError";
  return e;
}

class MemoryStorage implements StorageLike {
  map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

describe("isChunkLoadError", () => {
  it("knows webpack's ChunkLoadError and the browsers' failed dynamic imports", () => {
    expect(isChunkLoadError(chunkError())).toBe(true);
    const unnamed = new Error("Loading chunk 3869 failed.");
    expect(isChunkLoadError(unnamed)).toBe(true);
    expect(isChunkLoadError(new Error("Loading CSS chunk app-layout failed."))).toBe(true);
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/a.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
  });

  it("leaves every other error to the error screen", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError("Loading chunk 1 failed")).toBe(false);
  });
});

describe("decideRecovery", () => {
  it("reloads on the first chunk failure and records when", () => {
    const storage = new MemoryStorage();
    expect(decideRecovery(chunkError(), storage, 1_000_000)).toBe("reload");
    expect(storage.getItem(RELOAD_KEY)).toBe("1000000");
  });

  it("gives up on a second failure right after the reload: no loop", () => {
    const storage = new MemoryStorage();
    expect(decideRecovery(chunkError(), storage, 1_000_000)).toBe("reload");
    expect(decideRecovery(chunkError(), storage, 1_000_000 + 2_000)).toBe("gave-up");
    expect(decideRecovery(chunkError(), storage, 1_000_000 + RELOAD_GUARD_MS - 1)).toBe("gave-up");
  });

  it("recovers again from a later deploy", () => {
    const storage = new MemoryStorage();
    decideRecovery(chunkError(), storage, 1_000_000);
    expect(decideRecovery(chunkError(), storage, 1_000_000 + RELOAD_GUARD_MS)).toBe("reload");
  });

  it("does not reload for other errors, or without storage to guard with", () => {
    const storage = new MemoryStorage();
    expect(decideRecovery(new Error("boom"), storage, 1)).toBe("not-chunk-error");
    expect(storage.getItem(RELOAD_KEY)).toBeNull();
    expect(decideRecovery(chunkError(), null, 1)).toBe("gave-up");
    const refusing: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(decideRecovery(chunkError(), refusing, 1)).toBe("gave-up");
  });
});

describe("reloadIntoNewBuild", () => {
  function setup(waiting: WorkerLike | null) {
    const listeners: (() => void)[] = [];
    const container: ContainerLike = {
      controller: {},
      addEventListener: (_t, l) => void listeners.push(l),
    };
    const timers: { fn: () => void; ms: number }[] = [];
    let reloads = 0;
    const deps = {
      container,
      registration: { waiting },
      reload: () => void reloads++,
      setTimer: (fn: () => void, ms: number) => void timers.push({ fn, ms }),
    };
    return { deps, listeners, timers, reloads: () => reloads };
  }

  it("reloads at once with no waiting worker", () => {
    const s = setup(null);
    expect(reloadIntoNewBuild(s.deps)).toBe("reloaded");
    expect(s.reloads()).toBe(1);
  });

  it("switches a waiting worker in first and reloads once it controls, once", () => {
    const messages: unknown[] = [];
    const worker: WorkerLike = {
      state: "installed",
      postMessage: (m) => void messages.push(m),
      addEventListener: () => {},
    };
    const s = setup(worker);
    expect(reloadIntoNewBuild(s.deps)).toBe("skip-waiting");
    expect(messages).toEqual([SKIP_WAITING]);
    expect(s.reloads()).toBe(0);
    s.listeners.forEach((l) => l()); // controllerchange
    expect(s.reloads()).toBe(1);
    expect(s.timers[0]?.ms).toBe(SWITCH_TIMEOUT_MS);
    s.timers[0]?.fn(); // the fallback timer, too late: no second reload
    expect(s.reloads()).toBe(1);
  });

  it("reloads after the timeout if the worker never takes control", () => {
    const worker: WorkerLike = { state: "installed", postMessage: () => {}, addEventListener: () => {} };
    const s = setup(worker);
    reloadIntoNewBuild(s.deps);
    s.timers[0]?.fn();
    expect(s.reloads()).toBe(1);
  });

  it("reloads with no service worker at all", () => {
    let reloads = 0;
    expect(
      reloadIntoNewBuild({ container: null, registration: null, reload: () => void reloads++, setTimer: () => {} }),
    ).toBe("reloaded");
    expect(reloads).toBe(1);
  });
});
