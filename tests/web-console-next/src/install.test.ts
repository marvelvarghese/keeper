import {
  createInstallStore,
  installState,
  isIosSafari,
  isStandalone,
  showsInstallRow,
  type InstallEnvironment,
  type InstallWindow,
} from "@web-console-next/lib/install";

// keeper-offline KN-5: "Install app" in the workspace menu shows only where
// the browser can install the app — Chromium after `beforeinstallprompt`,
// iOS Safari through the Share sheet — and never inside the installed app.

/** A recording function (the ESM jest has no global `jest.fn`). */
function spy<R = void>(impl?: () => R) {
  const calls: unknown[][] = [];
  const f = (...args: unknown[]) => {
    calls.push(args);
    return impl ? impl() : (undefined as R);
  };
  return Object.assign(f, { calls });
}

const UA = {
  chromeMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  safariMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  ipadDesktop:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};

const env = (over: Partial<InstallEnvironment> = {}): InstallEnvironment => ({
  userAgent: UA.chromeMac,
  maxTouchPoints: 0,
  displayStandalone: false,
  navigatorStandalone: undefined,
  ...over,
});

describe("isIosSafari", () => {
  it("is Safari on an iPhone, and an iPad asking for the desktop site", () => {
    expect(isIosSafari(env({ userAgent: UA.iphoneSafari, maxTouchPoints: 5 }))).toBe(true);
    expect(isIosSafari(env({ userAgent: UA.ipadDesktop, maxTouchPoints: 5 }))).toBe(true);
  });
  it("is not Safari on a Mac, Chrome on iOS, or anything else", () => {
    expect(isIosSafari(env({ userAgent: UA.safariMac, maxTouchPoints: 0 }))).toBe(false);
    expect(isIosSafari(env({ userAgent: UA.iphoneChrome, maxTouchPoints: 5 }))).toBe(false);
    expect(isIosSafari(env({ userAgent: UA.androidChrome, maxTouchPoints: 5 }))).toBe(false);
    expect(isIosSafari(env({ userAgent: UA.firefox }))).toBe(false);
  });
});

describe("installState", () => {
  it("is installed in the standalone app, whatever else is true", () => {
    expect(isStandalone(env({ displayStandalone: true }))).toBe(true);
    expect(isStandalone(env({ navigatorStandalone: true }))).toBe(true);
    expect(installState(env({ displayStandalone: true }), true)).toBe("installed");
    expect(installState(env({ userAgent: UA.iphoneSafari, maxTouchPoints: 5, navigatorStandalone: true }), false)).toBe(
      "installed",
    );
  });
  it("is prompt once Chromium offered the install, and none before", () => {
    expect(installState(env(), true)).toBe("prompt");
    expect(installState(env(), false)).toBe("none");
    expect(installState(env({ userAgent: UA.androidChrome }), true)).toBe("prompt");
  });
  it("is ios in iOS Safari's tab, none in Firefox or desktop Safari", () => {
    expect(installState(env({ userAgent: UA.iphoneSafari, maxTouchPoints: 5, navigatorStandalone: false }), false)).toBe("ios");
    expect(installState(env({ userAgent: UA.firefox }), false)).toBe("none");
    expect(installState(env({ userAgent: UA.safariMac }), false)).toBe("none");
  });
  it("shows the row only for prompt and ios", () => {
    expect(showsInstallRow("prompt")).toBe(true);
    expect(showsInstallRow("ios")).toBe(true);
    expect(showsInstallRow("installed")).toBe(false);
    expect(showsInstallRow("none")).toBe(false);
  });
});

/** A window that records listeners, so the test can fire events. */
function fakeWindow(ua: string, standalone = false) {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const mediaListeners = new Set<() => void>();
  const media = {
    matches: standalone,
    addEventListener: (_t: "change", l: () => void) => void mediaListeners.add(l),
    removeEventListener: (_t: "change", l: () => void) => void mediaListeners.delete(l),
  };
  const win: InstallWindow = {
    addEventListener: (t, l) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(l);
    },
    removeEventListener: (t, l) => void listeners.get(t)?.delete(l),
    matchMedia: () => media,
    navigator: { userAgent: ua, maxTouchPoints: 0 },
  };
  return {
    win,
    fire: (type: string, event: unknown = {}) => listeners.get(type)?.forEach((l) => l(event)),
    setStandalone: (v: boolean) => {
      media.matches = v;
      mediaListeners.forEach((l) => l());
    },
    count: (type: string) => listeners.get(type)?.size ?? 0,
  };
}

function promptEvent(outcome: "accepted" | "dismissed") {
  return {
    preventDefault: spy(),
    prompt: spy(() => Promise.resolve()),
    userChoice: Promise.resolve({ outcome }),
  };
}

describe("createInstallStore", () => {
  it("keeps beforeinstallprompt, stops the browser's own banner, and tells subscribers", () => {
    const w = fakeWindow(UA.chromeMac);
    const store = createInstallStore(w.win);
    const seen = spy();
    store.subscribe(seen);
    expect(store.getState()).toBe("none");
    const e = promptEvent("accepted");
    w.fire("beforeinstallprompt", e);
    expect(e.preventDefault.calls.length).toBeGreaterThan(0);
    expect(store.getState()).toBe("prompt");
    expect(seen.calls).toHaveLength(1);
  });

  it("prompts once with the stashed event and reports the choice", async () => {
    const w = fakeWindow(UA.chromeMac);
    const store = createInstallStore(w.win);
    const e = promptEvent("accepted");
    w.fire("beforeinstallprompt", e);
    await expect(store.prompt()).resolves.toBe("accepted");
    expect(e.prompt.calls).toHaveLength(1);
    // Spent: the row goes until the browser offers again.
    expect(store.getState()).toBe("none");
    await expect(store.prompt()).resolves.toBe("unavailable");
  });

  it("is installed after appinstalled, and when the window turns standalone", () => {
    const w = fakeWindow(UA.chromeMac);
    const store = createInstallStore(w.win);
    w.fire("beforeinstallprompt", promptEvent("accepted"));
    w.fire("appinstalled");
    expect(store.getState()).toBe("installed");

    const w2 = fakeWindow(UA.chromeMac);
    const store2 = createInstallStore(w2.win);
    w2.setStandalone(true);
    expect(store2.getState()).toBe("installed");
  });

  it("starts installed in the standalone app", () => {
    expect(createInstallStore(fakeWindow(UA.chromeMac, true).win).getState()).toBe("installed");
  });

  it("stop() removes its listeners", () => {
    const w = fakeWindow(UA.chromeMac);
    const store = createInstallStore(w.win);
    expect(w.count("beforeinstallprompt")).toBe(1);
    store.stop();
    expect(w.count("beforeinstallprompt")).toBe(0);
    expect(w.count("appinstalled")).toBe(0);
  });
});
