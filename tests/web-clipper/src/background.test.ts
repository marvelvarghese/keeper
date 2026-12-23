export {};
// The background worker against a stand-in for the browser and the API.

const APP = "https://app.test";
const API = "https://api.test";
Object.assign(globalThis, { __APP_ORIGIN__: APP, __API_ORIGIN__: API });

type Reply = { ok: boolean; value?: unknown; error?: string; signedOut?: true };
let stored: Record<string, unknown> = {};
let tabs: Array<{ id: number; url: string }> = [];
let listener: (message: unknown, sender: unknown, respond: (r: Reply) => void) => boolean;
const accessLevels: unknown[] = [];
// Names from Google Meet: permissions, registered scripts, open tabs.
let granted = false;
let registered: Array<{ id: string }> = [];
let open: Array<{ id: number; url: string; audible?: boolean; is?: unknown; answer?: unknown }> = [];
let readTabs: number[] = [];
const injected: Array<[number, string[]]> = [];
const heard: Record<string, () => void> = {};
const names = {
  permissions: {
    contains: async () => granted,
    remove: async () => void (granted = false),
    onAdded: { addListener: (f: () => void) => void (heard.added = f) },
    onRemoved: { addListener: (f: () => void) => void (heard.removed = f) },
  },
  scripting: {
    getRegisteredContentScripts: async () => [...registered],
    // As the browser's own: slow, and strict about ids.
    unregisterContentScripts: async ({ ids }: { ids: string[] }) => {
      await new Promise((r) => setTimeout(r, 1));
      if (ids.some((id) => !registered.some((s) => s.id === id))) throw new Error("Nonexistent script ID");
      registered = registered.filter((s) => !ids.includes(s.id));
    },
    registerContentScripts: async (scripts: Array<{ id: string }>) => {
      await new Promise((r) => setTimeout(r, 1));
      if (scripts.some(({ id }) => registered.some((s) => s.id === id))) throw new Error("Duplicate script ID");
      registered.push(...scripts);
    },
    executeScript: async ({ target, files }: { target: { tabId: number }; files: string[] }) => void injected.push([target.tabId, files]),
  },
};
(globalThis as Record<string, unknown>).chrome = {
  runtime: { getManifest: () => ({}), id: "me", onInstalled: { addListener: (f: () => void) => void (heard.installed = f) }, getURL: (p: string) => `chrome-extension://me/${p}`, onMessage: { addListener: (f: typeof listener) => void (listener = f) } },
  storage: {
    local: {
      get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, structuredClone(stored[k])])),
      set: async (v: Record<string, unknown>) => void Object.assign(stored, structuredClone(v)),
      remove: async (k: string) => void delete stored[k],
      clear: async () => void (stored = {}),
      setAccessLevel: async (l: unknown) => void accessLevels.push(l),
    },
  },
  ...names,
  tabs: {
    query: async ({ url }: { url: string | string[] }) => open.filter((t) => [url].flat().some((u) => t.url.startsWith(u.slice(0, -1)))),
    sendMessage: async (id: number, message: { type: string }) => {
      const tab = open.find((t) => t.id === id)!;
      if (tab.is === undefined) throw new Error("no receiver");
      if (message.type === "meet-call") return tab.is;
      expect(message).toEqual({ type: "meet-names" });
      readTabs.push(id);
      return tab.answer;
    },
    create: async ({ url }: { url: string }) => (tabs.push({ id: tabs.length + 7, url }), tabs.at(-1)),
    update: async (id: number, { url }: { url: string }) => void (tabs.find((t) => t.id === id)!.url = url),
  },
};
await import("@web-clipper/background");

const POPUP = { id: "me", url: "chrome-extension://me/popup.html" };
const page = (over: Record<string, unknown> = {}) => ({ id: "me", url: `${APP}/clipper/connect?nonce=x`, frameId: 0, tab: { id: 7 }, ...over });
const send = (message: unknown, sender: unknown = POPUP) => new Promise<Reply | "ignored">((done) => (listener(message, sender, done) ? undefined : done("ignored")));

const calls: Array<{ method: string; path: string; auth: string | null; key: string | null; body: { id?: string; title: string; parentId: string | null; content: { markdown: string } } | null }> = [];
let answer: (path: string, method: string) => Response;
const ORG = { id: "org_1", name: "Acme", slug: "acme" };
const usual = (path: string, method: string): Response =>
  path === "/v1/organizations" ? Response.json({ data: { organizations: [ORG, { id: "org_2", name: "B", slug: "b" }] } })
  : method === "POST" ? Response.json({ data: { page: { id: "pg_new" } } }, { status: 201 })
  : Response.json({ data: { pages: [{ id: "pg_1", title: "", kind: "page", icon: null }, { id: "pg_2", title: "DB", kind: "database", icon: null }, { id: "pg_3", title: "Row", kind: "row", icon: null }] } });
globalThis.fetch = (async (url: string, init: RequestInit) => {
  const { origin, pathname, search } = new URL(url);
  expect(origin).toBe(API);
  const headers = new Headers(init.headers);
  calls.push({ method: init.method!, path: pathname + search, auth: headers.get("authorization"), key: headers.get("idempotency-key"), body: init.body ? JSON.parse(String(init.body)) : null });
  return answer(pathname, init.method!);
}) as typeof fetch;

const TOKEN = "sps_ses_0123456789abcdef";
beforeEach(() => {
  stored = {};
  tabs = [];
  calls.length = 0;
  answer = usual;
});
const now = Date.now;
afterEach(() => void (Date.now = now));

async function opened(): Promise<string> {
  expect(await send({ type: "connect" })).toMatchObject({ ok: true });
  const url = new URL(tabs.at(-1)!.url);
  expect(url.origin + url.pathname).toBe(`${APP}/clipper/connect`);
  return url.searchParams.get("nonce")!;
}

describe("connecting", () => {
  test("takes the token from the page it opened, with its nonce, once", async () => {
    const nonce = await opened();
    expect(nonce).toMatch(/^[\w-]{43}$/);
    expect(await send({ type: "opened", nonce }, page())).toEqual({ ok: true, value: true });
    expect(await send({ type: "token", nonce, token: TOKEN }, page())).toEqual({ ok: true, value: true });
    expect(stored).toEqual({ token: TOKEN });
    expect(await send({ type: "token", nonce, token: "sps_ses_another_one_here" }, page())).toEqual({ ok: true, value: false });
    expect(stored.token).toBe(TOKEN);
  });

  test("from nowhere else, with no other nonce, and not later", async () => {
    const nonce = await opened();
    const token = { type: "token", nonce, token: TOKEN };
    for (const from of [page({ url: "https://evil.test/clipper/connect" }), page({ url: `${APP}/w/acme` }), page({ url: `${APP}/clipper/connect/x` }), page({ frameId: 3 }), page({ id: "other" }), { id: "me" }]) expect(await send(token, from)).toBe("ignored");
    expect(await send(token, page({ tab: { id: 8 } }))).toMatchObject({ value: false });
    for (const bad of [{ ...token, nonce: "n".repeat(43) }, { ...token, nonce: undefined }, { ...token, token: "" }, { ...token, token: 7 }, { ...token, token: `${TOKEN}\r\nx: y` }]) expect(await send(bad, page())).toMatchObject({ value: false });
    // Nobody has started a connect, or it was long ago.
    const later = now() + 31 * 60_000;
    Date.now = () => later;
    expect(await send(token, page())).toMatchObject({ value: false });
    expect(stored.token).toBeUndefined();
  });

  test("connecting again ends the session there was", async () => {
    stored = { token: TOKEN };
    const nonce = await opened();
    const next = "sps_ses_another_one_here";
    expect(await send({ type: "token", nonce, token: next }, page())).toEqual({ ok: true, value: true });
    expect(stored.token).toBe(next);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toMatchObject([{ method: "POST", path: "/v1/auth/logout", auth: `Bearer ${TOKEN}` }]);
  });

  test("the page can ask for nothing the popup can", async () => {
    stored = { token: TOKEN };
    for (const type of ["state", "disconnect", "places", "save"]) expect(await send({ type, orgId: "org_1", query: "" }, page())).toMatchObject({ value: false });
    expect(calls).toHaveLength(0);
    expect(stored.token).toBe(TOKEN);
  });

  test("scripts on other pages cannot read what is stored", () => expect(accessLevels).toEqual([{ accessLevel: "TRUSTED_CONTEXTS" }]));

  test("disconnecting signs out in Keeper and forgets everything, answered or not", async () => {
    stored = { token: TOKEN, orgId: "org_1" };
    answer = () => new Response("", { status: 500 });
    expect(await send({ type: "disconnect" })).toMatchObject({ ok: true });
    expect(calls).toMatchObject([{ method: "POST", path: "/v1/auth/logout", auth: `Bearer ${TOKEN}` }]);
    expect(stored).toEqual({});
  });
});

describe("the popup", () => {
  test("is not connected without a token, or once Keeper refuses it", async () => {
    expect(await send({ type: "state" })).toEqual({ ok: true, value: { connected: false } });
    stored = { token: TOKEN };
    answer = () => new Response("", { status: 401 });
    expect(await send({ type: "state" })).toEqual({ ok: true, value: { connected: false } });
    // The edge answers the same while identity is down for a moment: the token is kept, and tried again.
    answer = usual;
    expect(await send({ type: "state" })).toMatchObject({ ok: true, value: { connected: true } });
  });

  test("keeps the token when Keeper can't be reached", async () => {
    stored = { token: TOKEN };
    answer = () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await send({ type: "state" })).toMatchObject({ ok: false, error: expect.stringContaining("can't be reached") });
    expect(stored.token).toBe(TOKEN);
  });

  test("lists pages to save under, not databases or rows", async () => {
    stored = { token: TOKEN };
    expect(await send({ type: "places", orgId: "org_1", query: "" })).toEqual({ ok: true, value: [{ id: "pg_1", title: "Untitled", icon: null }] });
    await send({ type: "places", orgId: "org_1", query: " a&b " });
    expect(calls.map((c) => c.path)).toEqual(["/v1/organizations/org_1/pages?all=1&limit=50", "/v1/organizations/org_1/pages?q=a%26b&limit=20"]);
  });
});

describe("saving", () => {
  const ID = "pg_00000000000040008000000000000001";
  const clip = { type: "save", orgId: "org_1", place: { id: "pg_1", title: "Reading" }, title: " Story ", url: "https://news.test/a", body: "Hello", id: ID };
  beforeEach(() => void (stored = { token: TOKEN }));

  test("makes a page there, and remembers where", async () => {
    expect(await send(clip)).toEqual({ ok: true, value: { url: `${APP}/w/acme/p/pg_new`, cut: false } });
    expect(calls.at(-1)).toMatchObject({ path: "/v1/organizations/org_1/pages", key: null, body: { id: ID, title: "Story", parentId: "pg_1", content: { markdown: "<https://news.test/a>\n\nHello" } } });
    expect(await send({ type: "state" })).toMatchObject({ value: { orgId: "org_1", places: { org_1: clip.place } } });
  });

  test("is tried shorter when Keeper finds it too long", async () => {
    let refusals = 1;
    answer = (path, method) => (method === "POST" && refusals-- > 0 ? new Response("{}", { status: 422 }) : usual(path, method));
    const body = Array.from({ length: 150 }, (_, i) => `P${i}`).join("\n\n");
    expect(await send({ ...clip, body })).toMatchObject({ ok: true, value: { cut: true } });
    const [first, second] = calls.filter((c) => c.method === "POST");
    expect(second!.body!.content.markdown.length).toBeLessThan(first!.body!.content.markdown.length);
    // A create that was refused made nothing, so the id is still free.
    expect(second!.body!.id).toBe(first!.body!.id);
  });

  test("tried again after no answer, asks for the same page, not a second one", async () => {
    let lost = 1;
    answer = (path, method) => {
      if (method === "POST" && lost-- > 0) throw new DOMException("late", "TimeoutError");
      return usual(path, method);
    };
    expect(await send(clip)).toMatchObject({ ok: false });
    expect(await send(clip)).toMatchObject({ ok: true });
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => [c.body!.id, c.key])).toEqual([[ID, null], [ID, null]]);
  });

  test("an id that is no use any more is changed, once", async () => {
    // What was made with it is in the trash: its content could not be written.
    answer = (path, method) => (method === "POST" && calls.filter((c) => c.method === "POST").length === 1 ? new Response("{}", { status: 409 }) : usual(path, method));
    expect(await send(clip)).toMatchObject({ ok: true });
    const ids = calls.filter((c) => c.method === "POST").map((c) => c.body!.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ID);
    expect(ids[1]).toMatch(/^pg_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/);
    expect(ids[1]).not.toBe(ID);
    calls.length = 0;
    answer = (path, method) => (method === "POST" ? new Response("{}", { status: 409 }) : usual(path, method));
    expect(await send(clip)).toMatchObject({ ok: false });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  test("says why it could not", async () => {
    for (const [status, words] of [[404, "can't add pages to Reading"], [403, "can't add pages to Reading"], [500, "Try again"], [422, "selection"], [401, "Connect"]] as const) {
      stored = { token: TOKEN };
      answer = (path, method) => (method === "POST" ? new Response("{}", { status }) : usual(path, method));
      expect(await send(clip)).toMatchObject({ ok: false, error: expect.stringContaining(words) });
      expect(stored.token).toBe(TOKEN);
    }
    stored = { token: TOKEN };
    answer = usual;
    expect(await send({ ...clip, orgId: "org_9" })).toMatchObject({ ok: false, error: expect.stringContaining("no longer") });
  });
});

describe("names from Google Meet", () => {
  const app = (over: Record<string, unknown> = {}) => page({ url: `${APP}/w/acme/p/pg_1`, ...over });
  const ask = (sender: unknown = app()) => send({ type: "meet-names" }, sender);
  const spoken = [{ name: "Priya", fromMs: 1, toMs: 2 }];
  const call = (id: number, over: Record<string, unknown> = {}) => ({ id, url: "https://meet.google.com/abc-defg-hij", is: { call: true, people: true }, answer: { lost: false, spoken }, ...over });
  beforeEach(() => {
    granted = true;
    registered = [];
    open = [];
    injected.length = 0;
    readTabs = [];
  });

  test("asks the one tab with a call, and says so when there is none, more than one, or it cannot be read", async () => {
    expect(await ask()).toEqual({ ok: true, value: { state: "none", spoken: [] } });
    const left = { is: { call: true, people: false } };
    open = [call(1), { id: 2, url: "https://meet.google.com/landing", is: { call: false, people: false } }, { id: 3, url: "https://meet.google.com/old-page-xyz" }, { id: 4, url: "https://news.test/" }, call(5, left)];
    expect(await ask()).toEqual({ ok: true, value: { state: "meet", spoken } });
    expect(readTabs).toEqual([1]);
    open = [call(1), call(2)];
    expect(await ask()).toEqual({ ok: true, value: { state: "several", spoken: [] } });
    expect(readTabs).toEqual([1]); // neither was read
    open = [call(1, { answer: { lost: true, spoken: [] } })];
    expect(await ask()).toEqual({ ok: true, value: { state: "lost", spoken: [] } });
    open = [call(1, left)];
    expect(await ask()).toEqual({ ok: true, value: { state: "none", spoken: [] } });
    open = [call(1, { ...left, audible: true })];
    expect(await ask()).toEqual({ ok: true, value: { state: "lost", spoken: [] } });
  });

  test("answers the app's own top page only, and nothing without the permission", async () => {
    open = [call(1)];
    expect(await ask(app({ url: "https://evil.test/w/acme" }))).toBe("ignored");
    expect(await ask(app({ frameId: 3 }))).toBe("ignored");
    expect(await ask(app({ id: "other" }))).toBe("ignored");
    granted = false;
    expect(await ask()).toEqual({ ok: true, value: { state: "none", spoken: [] } });
  });

  test("on puts the scripts in, open pages too; an update puts them back; off takes them away", async () => {
    open = [call(1), { id: 5, url: `${APP}/w/acme/home` }, { id: 6, url: "https://news.test/" }];
    expect(await send({ type: "names-set" })).toEqual({ ok: true, value: true });
    expect(registered.map((s) => s.id)).toEqual(["meet", "names-bridge"]);
    expect(injected.slice(0, 2)).toEqual([[1, ["meet.js"]], [5, ["names-bridge.js"]]]);
    // The browser says the permission changed while the popup asks for the same.
    heard.added!();
    expect(await send({ type: "names-set" })).toEqual({ ok: true, value: true });
    expect(registered).toHaveLength(2);
    registered = [];
    heard.installed!();
    await new Promise((r) => setTimeout(r, 30));
    expect(registered).toHaveLength(2);
    expect(await send({ type: "names-off" })).toEqual({ ok: true, value: false });
    expect([registered, granted]).toEqual([[], false]);
    expect(await send({ type: "names" })).toEqual({ ok: true, value: false });
  });
});

describe("names and the notice share one access, and nothing else (KW-6)", () => {
  const scripts = () => registered.map((s) => s.id);
  const both = async () => [(await send({ type: "names" })) as Reply, (await send({ type: "notice" })) as Reply].map((r) => r.value);
  beforeEach(() => {
    granted = false;
    registered = [];
    open = [];
  });

  test("the access given for one never turns on the other, though the popup closed while the browser asked", async () => {
    await send({ type: "notice-asked", other: false });
    granted = true;
    heard.added!();
    await new Promise((r) => setTimeout(r, 30));
    expect([await both(), scripts()]).toEqual([[false, true], ["recording-notice"]]);
    await send({ type: "names-asked", other: true });
    await send({ type: "names-set" });
    expect([await both(), scripts()]).toEqual([[true, true], ["meet", "names-bridge", "recording-notice"]]);
  });

  test("a notice that was refused does not come on later, with names", async () => {
    await send({ type: "notice-asked", other: false });
    await send({ type: "names-asked", other: false });
    granted = true;
    await send({ type: "names-set" });
    expect(await both()).toEqual([true, false]);
  });

  test("turning one off leaves the other; turning off both gives the access back", async () => {
    granted = true;
    stored = { meet: { names: true, notice: true } };
    await send({ type: "names-off" });
    expect([await both(), granted]).toEqual([[false, true], true]);
    await send({ type: "notice-off" });
    expect([await both(), granted, scripts()]).toEqual([[false, false], false, []]);
  });

  test("names that were on before there was a choice stay on, alone", async () => {
    granted = true;
    expect(await both()).toEqual([true, false]);
  });

  test("disconnecting the account changes neither", async () => {
    granted = true;
    stored = { token: TOKEN, meet: { names: false, notice: true }, notices: { mtg_1: 1 } };
    await send({ type: "disconnect" });
    expect(stored).toEqual({ meet: { names: false, notice: true }, notices: { mtg_1: 1 } });
    expect(await both()).toEqual([false, true]);
  });
});
