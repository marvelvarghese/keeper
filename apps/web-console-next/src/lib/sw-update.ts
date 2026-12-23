/**
 * "A new version of <product> is ready" (keeper-offline KN-5, design §6).
 *
 * A deploy changes /sw-manifest.js, so the browser installs a new service
 * worker beside the one in control; it waits (public/sw.js only calls
 * skipWaiting on a `SKIP_WAITING` message). `watchForUpdate` reports that
 * waiting worker once it is installed, and only when a worker already
 * controls the page: the very first install is not an update. `createUpdater`
 * is the toast's Reload: it posts `SKIP_WAITING` to the waiting worker and
 * reloads once, when the new worker takes control (`controllerchange`).
 *
 * Reload loops: the page reloads only after this tab asked for the switch,
 * and at most once; a `controllerchange` another tab caused is left alone
 * (that tab reloads itself, this one keeps its toast). With no waiting worker
 * left (another tab already switched) Reload just reloads.
 *
 * Plain objects in, so the tests drive it with fake registrations (no DOM).
 */

/** A ServiceWorker, the part used here. */
export interface WorkerLike {
  state: string;
  postMessage(message: unknown): void;
  addEventListener(type: "statechange", listener: () => void): void;
}

/** A ServiceWorkerRegistration, the part used here. */
export interface RegistrationLike {
  waiting: WorkerLike | null;
  installing: WorkerLike | null;
  addEventListener(type: "updatefound", listener: () => void): void;
  removeEventListener?(type: "updatefound", listener: () => void): void;
}

/** navigator.serviceWorker, the part used here. */
export interface ContainerLike {
  controller: unknown;
  addEventListener(type: "controllerchange", listener: () => void): void;
}

export const SKIP_WAITING = { type: "SKIP_WAITING" } as const;

/**
 * Call `onReady` when a new worker is installed and waiting. At once if one
 * already waits (installed on an earlier load); later as one finishes
 * installing. Each waiting worker is reported once.
 */
export function watchForUpdate(
  registration: RegistrationLike,
  container: ContainerLike,
  onReady: (worker: WorkerLike) => void,
): () => void {
  const reported = new Set<WorkerLike>();
  let stopped = false;
  const report = (worker: WorkerLike | null) => {
    if (stopped || !worker || reported.has(worker)) return;
    // No controller: this is the first worker of this browser, not an update.
    if (!container.controller) return;
    reported.add(worker);
    onReady(worker);
  };

  report(registration.waiting);

  const onUpdateFound = () => {
    const worker = registration.installing;
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed") report(registration.waiting ?? worker);
    });
  };
  registration.addEventListener("updatefound", onUpdateFound);
  return () => {
    stopped = true;
    registration.removeEventListener?.("updatefound", onUpdateFound);
  };
}

export interface Updater {
  /** The toast's Reload. Returns what it did, for the tests. */
  apply(registration: Pick<RegistrationLike, "waiting">): "skip-waiting" | "reloaded" | "pending";
}

/** One per page: `reload` is `() => window.location.reload()`. */
export function createUpdater(container: ContainerLike, reload: () => void): Updater {
  let asked = false;
  let reloaded = false;
  const reloadOnce = () => {
    if (reloaded) return;
    reloaded = true;
    reload();
  };
  container.addEventListener("controllerchange", () => {
    // Only the switch this tab asked for; never twice.
    if (asked) reloadOnce();
  });
  return {
    apply(registration) {
      if (reloaded) return "pending";
      const waiting = registration.waiting;
      if (!waiting) {
        // Already switched (another tab's Reload): the new worker is in
        // control, this page is the old version.
        reloadOnce();
        return "reloaded";
      }
      // A second press posts again (harmless): the first message may not
      // have reached a worker that was still settling.
      asked = true;
      waiting.postMessage(SKIP_WAITING);
      return "skip-waiting";
    },
  };
}
