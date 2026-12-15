import {
  SKIP_WAITING,
  createUpdater,
  watchForUpdate,
  type ContainerLike,
  type RegistrationLike,
  type WorkerLike,
} from "@web-console-next/lib/sw-update";

// keeper-offline KN-5: a deploy's new service worker waits; the app says
// "A new version … is ready" and Reload switches to it and reloads, once.

/** A recording function (the ESM jest has no global `jest.fn`). */
function spy() {
  const calls: unknown[][] = [];
  return Object.assign((...args: unknown[]) => void calls.push(args), { calls });
}

class FakeWorker implements WorkerLike {
  state = "installing";
  messages: unknown[] = [];
  private listeners = new Set<() => void>();
  postMessage(m: unknown) {
    this.messages.push(m);
  }
  addEventListener(_t: "statechange", l: () => void) {
    this.listeners.add(l);
  }
  setState(s: string) {
    this.state = s;
    this.listeners.forEach((l) => l());
  }
}

class FakeRegistration implements RegistrationLike {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  private listeners = new Set<() => void>();
  addEventListener(_t: "updatefound", l: () => void) {
    this.listeners.add(l);
  }
  removeEventListener(_t: "updatefound", l: () => void) {
    this.listeners.delete(l);
  }
  /** A deploy: a new worker starts installing, then waits. */
  deploy(): FakeWorker {
    const w = new FakeWorker();
    this.installing = w;
    this.listeners.forEach((l) => l());
    return w;
  }
  finish(w: FakeWorker) {
    this.installing = null;
    this.waiting = w;
    w.setState("installed");
  }
}

class FakeContainer implements ContainerLike {
  controller: unknown;
  private listeners = new Set<() => void>();
  constructor(controlled: boolean) {
    this.controller = controlled ? {} : null;
  }
  addEventListener(_t: "controllerchange", l: () => void) {
    this.listeners.add(l);
  }
  controllerChange() {
    this.controller = {};
    this.listeners.forEach((l) => l());
  }
}

describe("watchForUpdate", () => {
  it("reports a worker that finishes installing while the page is controlled", () => {
    const reg = new FakeRegistration();
    const onReady = spy();
    watchForUpdate(reg, new FakeContainer(true), onReady);
    const w = reg.deploy();
    expect(onReady.calls).toHaveLength(0);
    reg.finish(w);
    expect(onReady.calls).toHaveLength(1);
    expect(onReady.calls.at(-1)).toEqual([w]);
  });

  it("reports a worker already waiting from an earlier load", () => {
    const reg = new FakeRegistration();
    reg.waiting = new FakeWorker();
    const onReady = spy();
    watchForUpdate(reg, new FakeContainer(true), onReady);
    expect(onReady.calls.at(-1)).toEqual([reg.waiting]);
  });

  it("says nothing for the first install (no controller yet)", () => {
    const reg = new FakeRegistration();
    const onReady = spy();
    watchForUpdate(reg, new FakeContainer(false), onReady);
    reg.finish(reg.deploy());
    expect(onReady.calls).toHaveLength(0);
  });

  it("reports each waiting worker once, and nothing after stop", () => {
    const reg = new FakeRegistration();
    const onReady = spy();
    const stop = watchForUpdate(reg, new FakeContainer(true), onReady);
    const w = reg.deploy();
    reg.finish(w);
    w.setState("installed");
    expect(onReady.calls).toHaveLength(1);
    stop();
    reg.finish(reg.deploy());
    expect(onReady.calls).toHaveLength(1);
  });

  it("ignores a worker that fails to install (redundant)", () => {
    const reg = new FakeRegistration();
    const onReady = spy();
    watchForUpdate(reg, new FakeContainer(true), onReady);
    reg.deploy().setState("redundant");
    expect(onReady.calls).toHaveLength(0);
  });
});

describe("createUpdater", () => {
  it("posts SKIP_WAITING to the waiting worker and reloads on controllerchange", () => {
    const reg = new FakeRegistration();
    const c = new FakeContainer(true);
    const reload = spy();
    const updater = createUpdater(c, reload);
    const w = reg.deploy();
    reg.finish(w);
    expect(updater.apply(reg)).toBe("skip-waiting");
    expect(w.messages).toEqual([SKIP_WAITING]);
    expect(w.messages[0]).toEqual({ type: "SKIP_WAITING" });
    expect(reload.calls).toHaveLength(0);
    c.controllerChange();
    expect(reload.calls).toHaveLength(1);
  });

  it("reloads at most once, however many controllerchanges follow", () => {
    const reg = new FakeRegistration();
    const c = new FakeContainer(true);
    const reload = spy();
    const updater = createUpdater(c, reload);
    reg.finish(reg.deploy());
    updater.apply(reg);
    c.controllerChange();
    c.controllerChange();
    expect(reload.calls).toHaveLength(1);
    expect(updater.apply(reg)).toBe("pending");
    expect(reload.calls).toHaveLength(1);
  });

  it("does not reload for a switch another tab asked for", () => {
    const c = new FakeContainer(true);
    const reload = spy();
    createUpdater(c, reload);
    c.controllerChange();
    expect(reload.calls).toHaveLength(0);
  });

  it("just reloads when the new worker is already in control (no waiting worker)", () => {
    const reg = new FakeRegistration();
    const reload = spy();
    const updater = createUpdater(new FakeContainer(true), reload);
    expect(updater.apply(reg)).toBe("reloaded");
    expect(reload.calls).toHaveLength(1);
  });

  it("a second press before the switch posts again but still reloads once", () => {
    const reg = new FakeRegistration();
    const c = new FakeContainer(true);
    const reload = spy();
    const updater = createUpdater(c, reload);
    const w = reg.deploy();
    reg.finish(w);
    updater.apply(reg);
    updater.apply(reg);
    expect(w.messages).toHaveLength(2);
    c.controllerChange();
    expect(reload.calls).toHaveLength(1);
  });
});
