/**
 * "Install app" (keeper-offline KN-5, design §7): whether this browser can
 * install the app, and how.
 *
 *   prompt     Chromium fired `beforeinstallprompt`: the menu row calls its
 *              `prompt()`
 *   ios        Safari on an iPhone or iPad, not already on the Home Screen:
 *              the row opens a sheet, "Tap Share, then Add to Home Screen"
 *   installed  running as the installed app (`display-mode: standalone`, or
 *              iOS's `navigator.standalone`): no row
 *   none       anything else (Firefox, a desktop Safari, Chromium before or
 *              without the event): no row
 *
 * The store is started once (src/app/providers.tsx) so the event, which may
 * fire before the menu is ever opened, is kept. The rules are pure and take
 * their inputs as arguments, for the tests (no DOM).
 */

export type InstallState = "prompt" | "ios" | "installed" | "none";

/** What the browser says about itself. */
export interface InstallEnvironment {
  userAgent: string;
  /** `navigator.maxTouchPoints`: an iPad asks for the desktop site and says "Macintosh". */
  maxTouchPoints: number;
  /** `matchMedia("(display-mode: standalone)").matches` */
  displayStandalone: boolean;
  /** iOS Safari's `navigator.standalone`. */
  navigatorStandalone: boolean | undefined;
}

/** Chromium's `BeforeInstallPromptEvent`, the part used here. */
export interface InstallPromptEvent {
  preventDefault(): void;
  prompt(): Promise<unknown>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function isStandalone(env: Pick<InstallEnvironment, "displayStandalone" | "navigatorStandalone">): boolean {
  return env.displayStandalone || env.navigatorStandalone === true;
}

/**
 * Safari on iOS or iPadOS, where Add to Home Screen is in the Share sheet.
 * Other iOS browsers (Chrome, Firefox, Edge, Opera) say so in the agent; an
 * iPad in desktop mode reads "Macintosh" with a touch screen.
 */
export function isIosSafari(env: Pick<InstallEnvironment, "userAgent" | "maxTouchPoints">): boolean {
  const ua = env.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && env.maxTouchPoints > 1);
  return ios && /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
}

export function installState(env: InstallEnvironment, hasPrompt: boolean): InstallState {
  if (isStandalone(env)) return "installed";
  if (hasPrompt) return "prompt";
  if (isIosSafari(env)) return "ios";
  return "none";
}

/** Whether the workspace menu shows "Install app". */
export function showsInstallRow(state: InstallState): boolean {
  return state === "prompt" || state === "ios";
}

/** The window the store listens on: a stand-in in the tests. */
export interface InstallWindow {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  matchMedia(query: string): {
    matches: boolean;
    addEventListener?(type: "change", listener: () => void): void;
    removeEventListener?(type: "change", listener: () => void): void;
  };
  navigator: { userAgent: string; maxTouchPoints?: number; standalone?: boolean };
}

export const STANDALONE_QUERY = "(display-mode: standalone)";

export interface InstallStore {
  /** For React's useSyncExternalStore. */
  getState(): InstallState;
  subscribe(listener: () => void): () => void;
  /** Show the browser's install dialog; the event is spent either way. */
  prompt(): Promise<"accepted" | "dismissed" | "unavailable">;
  stop(): void;
}

export function createInstallStore(win: InstallWindow): InstallStore {
  let deferred: InstallPromptEvent | null = null;
  let installed = false;
  const listeners = new Set<() => void>();
  const media = win.matchMedia(STANDALONE_QUERY);

  const env = (): InstallEnvironment => ({
    userAgent: win.navigator.userAgent,
    maxTouchPoints: win.navigator.maxTouchPoints ?? 0,
    displayStandalone: installed || media.matches,
    navigatorStandalone: win.navigator.standalone,
  });
  let state = installState(env(), false);
  const recompute = () => {
    const next = installState(env(), deferred !== null);
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  };

  const onPrompt = (event: unknown) => {
    const e = event as InstallPromptEvent;
    // Keep the browser's own mini-infobar out of the way: the menu offers it.
    e.preventDefault();
    deferred = e;
    recompute();
  };
  const onInstalled = () => {
    deferred = null;
    installed = true;
    recompute();
  };
  win.addEventListener("beforeinstallprompt", onPrompt);
  win.addEventListener("appinstalled", onInstalled);
  media.addEventListener?.("change", recompute);

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async prompt() {
      const e = deferred;
      if (!e) return "unavailable";
      // A BeforeInstallPromptEvent can be prompted once.
      deferred = null;
      recompute();
      try {
        await e.prompt();
        const choice = e.userChoice ? await e.userChoice : { outcome: "dismissed" as const };
        return choice.outcome;
      } catch {
        return "dismissed";
      }
    },
    stop() {
      win.removeEventListener("beforeinstallprompt", onPrompt);
      win.removeEventListener("appinstalled", onInstalled);
      media.removeEventListener?.("change", recompute);
      listeners.clear();
    },
  };
}

let shared: InstallStore | null = null;

/** The app's one store, started on first use in the browser; null on the server. */
export function installStore(): InstallStore | null {
  if (typeof window === "undefined") return null;
  if (!shared) shared = createInstallStore(window as unknown as InstallWindow);
  return shared;
}
