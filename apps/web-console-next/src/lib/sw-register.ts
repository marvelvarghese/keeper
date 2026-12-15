/**
 * Registers the service worker (`public/sw.js`, keeper-offline KN-2) in
 * production builds only: `next dev` serves unhashed, changing chunks that a
 * cache-first worker would pin. A new worker waits and takes over on the next
 * load, or when the "A new version of <product> is ready" toast's Reload posts
 * `{ type: "SKIP_WAITING" }` to it (KN-5, src/lib/sw-update.ts).
 */

export const SW_URL = "/sw.js";

// Next inlines `process.env.NODE_ENV` in the browser bundle; there is no
// `process` object there, so it must be read verbatim, never behind a
// `typeof process` guard (which the bundle resolves to "undefined").
declare const process: { env: Record<string, string | undefined> };

export function shouldRegisterServiceWorker(env: string | undefined, hasServiceWorker: boolean): boolean {
  return env === "production" && hasServiceWorker;
}

/** The registration, for the update prompt (src/lib/sw-update.ts); null when there is no worker. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined") return Promise.resolve(null);
  const env = process.env.NODE_ENV;
  if (!shouldRegisterServiceWorker(env, "serviceWorker" in navigator)) return Promise.resolve(null);
  // `updateViaCache: "none"`: the browser checks sw.js and its imported
  // manifest against the server on every update check.
  return navigator.serviceWorker.register(SW_URL, { scope: "/", updateViaCache: "none" }).catch(() => {
    // No worker (private mode, a refused scope): the app works online as before.
    return null;
  });
}
