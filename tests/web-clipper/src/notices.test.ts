export {};
// KW-6: the recording notice in a Google Meet chat: the worker, the script on
// the app's pages, and what runs in the call.

import { page } from "./dom";

const APP = "https://app.test";
Object.assign(globalThis, { __APP_ORIGIN__: APP, __API_ORIGIN__: "https://api.test" });

type Reply = { ok: boolean; value?: unknown };
let granted = true;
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
  runtime: { id: "me", getURL: (p: string) => `chrome-extension://me/${p}`, onInstalled: on, onStartup: on, onMessage: { addListener: (f: typeof listener) => void (listener = f) } },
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
    expect(await notice()).toEqual({ ok: true, value: "already" });
    expect(posted).toHaveLength(1);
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
function call({ open = false, chat = true, takes = true, value = "", max = 500, disabled = false } = {}) {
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
    box.addEventListener("input", () => (button.disabled = box.value === ""));
    button.addEventListener("click", () => {
      if (!takes) return;
      sent.push(box.value);
      box.value = "";
    });
  };
  if (open) show();
  doc.getElementById("chat")?.addEventListener("click", () => (panel.firstChild ? panel.replaceChildren() : setTimeout(show, 20)));
  return { sent, isOpen: () => panel.firstChild !== null, box: () => panel.querySelector("textarea") };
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

  test("sent as source to another page, each function still works", async () => {
    const there = call();
    const again = (0, eval)(`(${postToChat.toString()})`) as typeof postToChat;
    expect(await again("Hi")).toBe("posted");
    expect(there.sent).toEqual(["Hi"]);
  });
});
