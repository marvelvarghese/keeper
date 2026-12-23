export {};
// KW-6: the recording notice in a Google Meet chat: the worker, the script on
// the app's pages, and what runs in the call.

import { page } from "./dom";

const APP = "https://app.test";
Object.assign(globalThis, { __APP_ORIGIN__: APP, __API_ORIGIN__: "https://api.test" });

type Reply = { ok: boolean; value?: unknown };
let granted = true;
let manifest: Record<string, unknown> = {};
let stored: Record<string, unknown> = {};
let tabs: Array<{ id: number; url: string; inCall?: boolean }> = [];
let registered: string[] = [];
let run: (tabId: number, text: string) => unknown = () => "posted";
const posted: Array<[tab: number, text: string]> = [];
const put: number[] = [];
let listener: (message: unknown, sender: unknown, respond: (r: Reply) => void) => boolean;
const heard: Array<() => void> = [];
const on = { addListener: (f: () => void) => void heard.push(f) };
(globalThis as Record<string, unknown>).chrome = {
  permissions: { contains: async () => granted, onAdded: on, onRemoved: on },
  runtime: { id: "me", getManifest: () => manifest, getURL: (p: string) => `chrome-extension://me/${p}`, onInstalled: on, onStartup: on, onMessage: { addListener: (f: typeof listener) => void (listener = f) } },
  storage: { local: { get: async () => structuredClone(stored), set: async (v: Record<string, unknown>) => void Object.assign(stored, structuredClone(v)) } },
  tabs: { query: async ({ url }: { url: string | string[] }) => tabs.filter((t) => [url].flat().some((u) => t.url.startsWith(u.slice(0, -1)))) },
  scripting: {
    getRegisteredContentScripts: async () => registered.map((id) => ({ id })),
    registerContentScripts: async (scripts: Array<{ id: string }>) => void registered.push(...scripts.map((script) => script.id)),
    unregisterContentScripts: async () => void (registered = []),
    executeScript: async ({ target, func, args, files }: { target: { tabId: number }; func?: { name: string }; args?: [string]; files?: string[] }) => {
      if (files) return put.push(target.tabId), [{}];
      if (func!.name === "inCall") return [{ result: tabs.find((t) => t.id === target.tabId)!.inCall ?? false }];
      posted.push([target.tabId, args![0]]);
      return [{ result: await run(target.tabId, args![0]) }];
    },
  },
};
await import("@web-clipper/background");
const { inCall, postToChat } = await import("@web-clipper/post-notice");

const MEETING = `mtg_${"a".repeat(32)}`;
const fromApp = (over: Record<string, unknown> = {}) => ({ id: "me", url: `${APP}/w/acme/p/pg_1`, frameId: 0, tab: { id: 1 }, ...over });
const send = (message: unknown, sender: unknown = fromApp()) => new Promise<Reply | "ignored">((done) => (listener(message, sender, done) ? undefined : done("ignored")));
const notice = (over: Record<string, unknown> = {}) => send({ type: "notice", meetingId: MEETING, text: "I am recording.", ...over });
const CALL = { id: 5, url: "https://meet.google.com/abc-defg-hij?authuser=0", inCall: true };

beforeEach(() => {
  granted = true;
  manifest = {};
  stored = { meet: { names: false, notice: true } };
  tabs = [CALL];
  posted.length = put.length = 0;
  registered = [];
  run = () => "posted";
});

describe("the worker", () => {
  test("posts a meeting's notice once, in the one call there is", async () => {
    tabs = [CALL, { id: 6, url: "https://meet.google.com/landing", inCall: true }, { id: 7, url: "https://meet.google.com/xyz-abcd-efg", inCall: false }];
    const both = await Promise.all([notice(), notice()]);
    expect(both).toEqual([{ ok: true, value: "posted" }, { ok: true, value: "already" }]);
    expect(posted).toEqual([[5, "I am recording."]]);
    expect(await notice({ meetingId: `mtg_${"b".repeat(32)}` })).toEqual({ ok: true, value: "posted" });
  });

  test("with no call, or with two, posts nothing, and may be asked again", async () => {
    tabs = [{ ...CALL, inCall: false }];
    expect(await notice()).toEqual({ ok: true, value: "no_call" });
    tabs = [CALL, { ...CALL, id: 9 }];
    expect(await notice()).toEqual({ ok: true, value: "several_calls" });
    expect(posted).toEqual([]);
    tabs = [CALL];
    run = () => "no_chat";
    expect(await notice()).toEqual({ ok: true, value: "no_chat" });
    run = () => "posted";
    expect(await notice()).toEqual({ ok: true, value: "posted" });
  });

  test("not knowing whether it was posted, never posts it again", async () => {
    run = () => undefined;
    expect(await notice()).toEqual({ ok: true, value: "unsure" });
    // And says so again: "already" would read as posted.
    expect(await notice()).toEqual({ ok: true, value: "unsure" });
    expect(posted).toHaveLength(1);
  });

  test("a worker that is stopped while it posts does not post again when it is back", async () => {
    let noted: unknown;
    run = () => ((noted = structuredClone(stored.notices)), "posted");
    await notice();
    expect(noted).toEqual({ [MEETING]: { at: expect.any(Number), sure: false } });
    stored.notices = noted;
    expect(await notice()).toEqual({ ok: true, value: "unsure" });
    expect(posted).toHaveLength(1);
  });

  test("remembers a meeting for as long as it can be recorded, and not for good", async () => {
    const hours = (n: number) => ({ [MEETING]: { at: Date.now() - n * 3_600_000, sure: true } });
    stored.notices = hours(47);
    expect(await notice()).toEqual({ ok: true, value: "already" });
    stored.notices = hours(49);
    expect(await notice()).toEqual({ ok: true, value: "posted" });
  });

  test("in Firefox the access alone never reads names", async () => {
    manifest = { browser_specific_settings: {} };
    stored = {};
    await new Promise((r) => (heard[0]!(), setTimeout(r, 5)));
    expect(registered).toEqual([]);
    manifest = {};
    await new Promise((r) => (heard[0]!(), setTimeout(r, 5)));
    expect(registered).toEqual(["meet", "names-bridge"]);
  });

  test("turned off, or asked by anything but the app's own page, does nothing", async () => {
    for (const from of [fromApp({ url: "https://evil.test/" }), fromApp({ frameId: 2 }), fromApp({ id: "other" })]) expect(await send({ type: "notice", meetingId: MEETING, text: "x" }, from)).toBe("ignored");
    for (const bad of [{ text: "" }, { text: "a".repeat(1_201) }, { text: 7 }, { meetingId: "mtg_1" }]) expect(await notice(bad)).toEqual({ ok: true, value: "failed" });
    granted = false;
    expect(await send({ type: "notice-on" })).toEqual({ ok: true, value: false });
    expect(await notice()).toEqual({ ok: true, value: "failed" });
    expect(posted).toEqual([]);
  });

  test("chosen for names alone, the same access posts nothing", async () => {
    stored = { meet: { names: true, notice: false } };
    expect(await send({ type: "notice-on" })).toEqual({ ok: true, value: false });
    expect(await notice()).toEqual({ ok: true, value: "failed" });
    expect(posted).toEqual([]);
  });

  test("turning it on reaches the app's pages, open ones too; turning it off lets go of them", async () => {
    tabs = [CALL, { id: 2, url: `${APP}/w/acme/home` }];
    const changed = async () => (heard[0]!(), new Promise((r) => setTimeout(r, 5)));
    await changed();
    expect([registered, put]).toEqual([["recording-notice"], [2]]);
    granted = false;
    await changed();
    expect(registered).toEqual([]);
  });
});

/** A Meet call as far as these scripts know it. */
function call({ open = false, chat = true, takes = true, ready = 0, next = "", value = "", max = 500, disabled = false } = {}) {
  const doc = page(
    `<button><i>call_end</i></button>${chat ? '<button id="chat"><i>chat</i></button>' : ""}<div id="panel"></div>`,
    CALL.url,
  );
  const win = doc.defaultView!;
  Object.assign(globalThis, { HTMLTextAreaElement: win.HTMLTextAreaElement, Event: win.Event });
  const sent: string[] = [];
  const panel = doc.getElementById("panel")!;
  const show = () => {
    panel.innerHTML = `<div id="messages">Jo: the password is hunter2</div><div><div><textarea name="chatTextInput" maxlength="${max}"></textarea></div><button disabled><i>send</i></button></div>`;
    // Reading what others wrote is a failure of these tests.
    for (const key of ["textContent", "innerText", "innerHTML"]) Object.defineProperty(doc.getElementById("messages")!, key, { get: () => { throw new Error("read the chat"); } });
    const box = panel.querySelector("textarea")!;
    const button = panel.querySelector("button")!;
    box.value = value;
    box.disabled = disabled;
    box.addEventListener("input", () => void setTimeout(() => (button.disabled = box.value === ""), ready));
    button.addEventListener("click", () => {
      if (!takes) return;
      sent.push(box.value);
      box.value = next;
    });
  };
  if (open) show();
  doc.getElementById("chat")?.addEventListener("click", () => (panel.firstChild ? panel.replaceChildren() : setTimeout(show, 20)));
  return { sent, isOpen: () => panel.firstChild !== null, box: () => panel.querySelector("textarea"), close: () => panel.replaceChildren() };
}

describe("in the call", () => {
  test("a call is known by the button that leaves it", () => {
    call();
    expect(inCall()).toBe(true);
    page("<button><i>videocam</i></button>");
    expect(inCall()).toBe(false);
  });

  test("opens the chat, sends the text once, and closes it; one that was open stays open", async () => {
    const closed = call();
    expect(await postToChat("I am recording.\nSee it.")).toBe("posted");
    expect([closed.sent, closed.isOpen()]).toEqual([["I am recording.\nSee it."], false]);
    const open = call({ open: true });
    expect(await postToChat("Hi")).toBe("posted");
    expect([open.sent, open.isOpen()]).toEqual([["Hi"], true]);
  });

  test("says why not, and leaves what the person was writing", async () => {
    expect([call({ chat: false }), await postToChat("Hi")][1]).toBe("no_chat");
    expect([call({ open: true, disabled: true }), await postToChat("Hi")][1]).toBe("no_chat");
    const draft = call({ open: true, value: "I think" });
    expect(await postToChat("Hi")).toBe("draft");
    expect([draft.sent, draft.box()!.value]).toEqual([[], "I think"]);
    const long = call({ open: true, max: 5 });
    expect(await postToChat("Hello all")).toBe("too_long");
    expect(long.sent).toEqual([]);
  });

  test("a message the call does not take is taken back out of the field", async () => {
    const stuck = call({ open: true, takes: false });
    expect(await postToChat("Hi")).toBe("unsure");
    expect(stuck.box()!.value).toBe("");
  }, 10_000);

  test("what the person types while it posts is not sent with it, and not lost", async () => {
    const typing = async (over: Parameters<typeof call>[0], after: number) => {
      const it = call({ open: true, ...over });
      const going = postToChat("NOTICE");
      setTimeout(() => (it.box()!.value += " my draft"), after);
      return [await going, it.sent, it.box()!.value];
    };
    expect(await typing({ ready: 150 }, 50)).toEqual(["draft", [], " my draft"]);
    // Send never comes alive.
    expect(await typing({ ready: 4_000 }, 1_000)).toEqual(["draft", [], " my draft"]);
    // It was clicked, and the call does not take it.
    expect(await typing({ takes: false }, 1_000)).toEqual(["unsure", [], " my draft"]);
    // Already writing the next one: this one was taken.
    const next = call({ open: true, next: "And I" });
    expect([await postToChat("NOTICE"), next.sent, next.box()!.value]).toEqual(["posted", ["NOTICE"], "And I"]);
  }, 20_000);

  test("when the person sends, changes or clears it, whether it went is not known, and is not said", async () => {
    const doing = async (over: Parameters<typeof call>[0], after: number, change: (box: HTMLTextAreaElement) => void) => {
      const it = call({ open: true, ...over });
      const going = postToChat("NOTICE");
      setTimeout(() => {
        const box = it.box()!;
        change(box);
        box.dispatchEvent(new (box.ownerDocument.defaultView!.Event)("input", { bubbles: true }));
      }, after);
      return [await going, it.sent, it.box()!.value];
    };
    // Enter, before Send comes alive.
    expect(await doing({ ready: 400 }, 50, (box) => (box.value = ""))).toEqual(["unsure", [], ""]);
    // Send was clicked, and the call does not take it.
    expect(await doing({ takes: false }, 400, (box) => (box.value = ""))).toEqual(["unsure", [], ""]);
    expect(await doing({ takes: false }, 400, (box) => (box.value = "NOTIC"))).toEqual(["unsure", [], "NOTIC"]);
  }, 10_000);

  test("a chat it opened for nothing is closed again", async () => {
    const draft = call({ value: "I think" });
    expect([await postToChat("NOTICE"), draft.isOpen()]).toEqual(["draft", false]);
    const long = call({ max: 3 });
    expect([await postToChat("NOTICE"), long.isOpen()]).toEqual(["too_long", false]);
  });

  test("when Send never comes alive the text is taken back", async () => {
    const it = call({ ready: 4_000 });
    expect(await postToChat("NOTICE")).toBe("failed");
    expect([it.sent, it.isOpen()]).toEqual([[], false]);
    const open = call({ open: true, ready: 4_000 });
    await postToChat("NOTICE");
    expect(open.box()!.value).toBe("");
  }, 10_000);

  test("a chat the person closes meanwhile stays closed", async () => {
    const it = call({ ready: 400 });
    const going = postToChat("NOTICE");
    setTimeout(it.close, 300);
    expect(await going).toBe("failed");
    await new Promise((r) => setTimeout(r, 60));
    expect([it.sent, it.isOpen()]).toEqual([[], false]);
  }, 15_000);

  test("sent as source to another page, each function still works", async () => {
    const there = call();
    const again = (0, eval)(`(${postToChat.toString()})`) as typeof postToChat;
    expect(await again("Hi")).toBe("posted");
    expect(there.sent).toEqual(["Hi"]);
  });
});

describe("the script on the app's pages", () => {
  const NONCE = "n".repeat(32);
  /** The page, its worker answering with `on` and `reply`; what the page was told, and what the worker was asked. */
  async function there(on: unknown, reply: unknown, framed = false): Promise<[told: unknown[], asked: unknown[]]> {
    const doc = page("<p></p>", `${APP}/w/acme/p/pg_1`);
    const win = doc.defaultView!;
    const told: unknown[] = [];
    const asked: unknown[] = [];
    Object.assign(win, { postMessage: (message: unknown) => void told.push(message) });
    Object.assign(globalThis, { location: win.location, keeperNotice: undefined, window: framed ? Object.create(win, { top: { value: {} } }) : win });
    const { runtime } = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome;
    runtime.sendMessage = async (request: { type: string }) => (asked.push(request), request.type === "notice-on" ? on : reply);
    (import.meta as unknown as { jest: { resetModules(): void } }).jest.resetModules();
    await import("@web-clipper/notice");
    win.dispatchEvent(new win.MessageEvent("message", { data: { type: "keeper-notice", nonce: NONCE, meetingId: MEETING, text: "Hi" }, origin: APP, source: win as unknown as Window }));
    await new Promise((r) => setTimeout(r, 10));
    return [told, asked];
  }
  const heardIt = { type: "keeper-notice-heard", nonce: NONCE };
  const done = (outcome: string) => ({ type: "keeper-notice-done", nonce: NONCE, outcome });

  test("hands the notice on and says how it went; turned off, or in a frame, it is silent; without an answer it is unsure", async () => {
    const on = { ok: true, value: true };
    expect(await there(on, { ok: true, value: "posted" })).toEqual([[heardIt, done("posted")], [{ type: "notice-on" }, { type: "notice", meetingId: MEETING, text: "Hi" }]]);
    expect(await there({ ok: true, value: false }, { ok: true, value: "posted" })).toEqual([[], [{ type: "notice-on" }]]);
    expect(await there(undefined, undefined)).toEqual([[], [{ type: "notice-on" }]]);
    for (const none of [undefined, { ok: false, error: "x" }]) expect((await there(on, none))[0]).toEqual([heardIt, done("unsure")]);
    expect(await there(on, { ok: true, value: "posted" }, true)).toEqual([[], []]);
  });
});
