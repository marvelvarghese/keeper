import { readDepth, writeDepth } from "@web-console-next/lib/chat/depth";
import type { ChatSourcePart, PublicChatMessage } from "@saas/contracts/chat";
import { applyLive, defaultScope, isRunning, runFailure, sameScope, sendFailure, sourceHref, sourceTitle, textOf, suggestions } from "@web-console-next/lib/chat/chat";
import { ChatSocket, chatSocketUrl } from "@web-console-next/lib/chat/chat-socket";
import type { SocketLike } from "@web-console-next/lib/meetings/live-socket";

const answer = (more: Partial<PublicChatMessage> = {}): PublicChatMessage => ({ id: "msg_a", seq: 2, role: "assistant", parts: [], status: "running", error: null, tokens: 0, createdAt: "", ...more });
const PAGE = `pg_${"a".repeat(32)}`;

describe("the answer as it comes", () => {
  it("adds text, takes the whole message in its place, and adds nothing to one that is over", () => {
    let list = [answer({ id: "msg_q", role: "user", status: "done", parts: [{ type: "text", text: "When?" }] }), answer()];
    list = applyLive(list, { type: "text", messageId: "msg_a", text: "In " });
    list = applyLive(list, { type: "text", messageId: "msg_a", text: "March" });
    expect(textOf(list[1]!)).toBe("In March");
    expect(isRunning(list)).toBe(true);
    list = applyLive(list, { type: "message", message: answer({ status: "done", parts: [{ type: "text", text: "In March [1]" }] }) });
    list = applyLive(list, { type: "text", messageId: "msg_a", text: " late" });
    expect(textOf(list[1]!)).toBe("In March [1]");
    expect(isRunning(list)).toBe(false);
    expect(list).toHaveLength(2);
  });
});

describe("sources", () => {
  const source: ChatSourcePart = { type: "source", n: 1, kind: "page", pageId: PAGE, title: "Plan" };
  it("open the page, at the block or the moment", () => {
    expect(sourceHref("acme", source)).toBe(`/w/acme/p/${PAGE}`);
    expect(sourceHref("acme", { ...source, blockId: "b 1" })).toBe(`/w/acme/p/${PAGE}#block-b%201`);
    const said: ChatSourcePart = { ...source, kind: "meeting", title: "", blockId: "b", ms: 3_761_000 };
    expect(sourceHref("acme", said)).toBe(`/w/acme/p/${PAGE}#t=62:41`);
    expect(sourceTitle(said)).toBe("Untitled meeting, 62:41");
  });
});

describe("scope and failures", () => {
  it("starts as the page on screen, or everything", () => {
    expect(defaultScope(PAGE)).toEqual({ kind: "page", pageId: PAGE });
    for (const none of [null, "new", "pg_1"]) expect(defaultScope(none)).toEqual({ kind: "all" });
    expect(sameScope({ kind: "page", pageId: PAGE }, { kind: "all" })).toBe(false);
  });
  it("says what a member can do about it", () => {
    expect(sendFailure({ code: "llm_not_configured", status: 503 })).toMatch(/isn't set up/);
    expect(sendFailure({ code: "rate_limited", status: 429 })).toMatch(/in a moment/);
    expect(sendFailure({ code: "turned_off_by_workspace", status: 403 })).toMatch(/turned AI questions off/);
    expect(sendFailure(new TypeError("x"))).toMatch(/Try again/);
    expect(runFailure("interrupted").retry).toBe(true);
    expect(runFailure("refusal").retry).toBe(false);
  });
});

describe("the socket", () => {
  class Fake implements SocketLike {
    binaryType = "";
    readyState = 1;
    onopen = null;
    onmessage: SocketLike["onmessage"] = null;
    onclose: SocketLike["onclose"] = null;
    onerror: SocketLike["onerror"] = null;
    closed = false;
    constructor(readonly url: string, readonly protocols: string[]) {}
    send(): void {}
    close(): void {
      this.closed = true;
    }
  }
  function open() {
    const sockets: Fake[] = [];
    const waits: Array<{ fn: () => void; ms: number }> = [];
    const events: unknown[] = [];
    const ends: string[] = [];
    const socket = new ChatSocket({
      url: chatSocketUrl("https://api.example/", "org_1", "chat_1"),
      token: "t",
      createSocket: (url, protocols) => (sockets.push(new Fake(url, protocols)), sockets.at(-1)!),
      timers: { setTimeout: (fn, ms) => waits.push({ fn, ms }), clearTimeout: () => undefined },
      onEvent: (e) => events.push(e),
      onEnd: (why) => ends.push(why),
    });
    socket.open();
    return { socket, sockets, waits, events, ends };
  }
  const say = (ws: Fake, data: unknown) => ws.onmessage?.({ data: JSON.stringify(data) });

  it("carries the token as a subprotocol, not in the address", () => {
    const { sockets } = open();
    expect(sockets[0]!.url).toBe("wss://api.example/v1/organizations/org_1/chats/chat_1/live");
    expect(sockets[0]!.protocols).toEqual(["keeper.v1", "bearer.t"]);
  });

  it("opens another when it drops, and ends once with the answer", () => {
    const t = open();
    t.sockets[0]!.onclose?.({ code: 1006, reason: "" });
    expect(t.waits.map((w) => w.ms)).toEqual([1_000]);
    t.waits[0]!.fn();
    say(t.sockets[1]!, { type: "message", message: answer() });
    expect(t.ends).toEqual([]);
    say(t.sockets[1]!, { type: "message", message: answer({ status: "done" }) });
    t.sockets[1]!.onclose?.({ code: 4000, reason: "" });
    expect(t.ends).toEqual(["done"]);
    expect(t.events).toHaveLength(2);
    expect(t.sockets[1]!.closed).toBe(true);
  });

  it("gives up after five tries in a row, or at once when refused, and tells nothing once closed", () => {
    const t = open();
    for (let i = 0; i < 6; i++) {
      t.sockets.at(-1)!.onclose?.({ code: 1006, reason: "" });
      t.waits[i]?.fn();
    }
    expect(t.sockets).toHaveLength(6);
    expect(t.ends).toEqual(["lost"]);
    const refused = open();
    refused.sockets[0]!.onclose?.({ code: 4401, reason: "" });
    expect(refused.ends).toEqual(["lost"]);
    const closed = open();
    closed.socket.close();
    say(closed.sockets[0]!, { type: "idle" });
    expect([closed.ends, closed.events]).toEqual([[], []]);
  });
});

it("while the page's meeting is recorded, it offers what is asked then (KH-6)", () => {
  const page = { kind: "page" as const, pageId: "pg_" + "a".repeat(32) };
  expect(suggestions(page, true)[0]).toBe("What did I miss?");
  expect(suggestions({ kind: "all" }, true)).toEqual(suggestions({ kind: "all" }));
});

it("remembers Fast or Deep on this device, and is Fast where it cannot (KH-7)", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  expect(readDepth(storage)).toBe("fast");
  writeDepth(storage, "deep");
  expect(readDepth(storage)).toBe("deep");
  const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
  expect(() => writeDepth(broken, "deep")).not.toThrow();
  expect([readDepth(broken), readDepth(null)]).toEqual(["fast", "fast"]);
});
