import {
  LIVE_BUFFER_MS,
  LiveSocket,
  liveSocketProtocols,
  liveSocketUrl,
  type LiveOfflineReason,
  type LiveSocketOptions,
  type LiveSocketState,
  type LiveTimers,
  type SocketLike,
} from "@web-console-next/lib/meetings/live-socket";
import type { MeetingLiveSegmentMessage, MeetingLiveServerMessage } from "@saas/contracts/meetings-live";

// The live socket's state machine (KG-7), driven with a fake WebSocket and
// fake timers.

// --- fakes ----------------------------------------------------------------------

class FakeTimers implements LiveTimers {
  t = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  advance(ms: number): void {
    const until = this.t + ms;
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.timers) if (entry[1].at <= until && (!due || entry[1].at < due[1].at)) due = entry;
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = due[1].at;
      due[1].fn();
    }
    this.t = until;
  }
}

class FakeSocket implements SocketLike {
  binaryType = "blob";
  readyState = 0;
  sent: Array<string | ArrayBuffer> = [];
  closedWith: number | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}
  send(data: string | ArrayBuffer): void {
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closedWith = code ?? 1005;
    this.readyState = 3;
  }
  // The server's side.
  accept(ready: { role?: "writer" | "viewer"; clockMs?: number } = {}): void {
    this.readyState = 1;
    this.onopen?.({});
    this.say({ type: "ready", role: ready.role ?? "writer", clockMs: ready.clockMs ?? 0 });
  }
  say(msg: MeetingLiveServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }
  /** Binary frames sent, as their first byte (the tests number frames by it). */
  get frames(): number[] {
    return this.sent.filter((d): d is ArrayBuffer => typeof d !== "string").map((b) => new Uint8Array(b)[0]!);
  }
  get texts(): unknown[] {
    return this.sent.filter((d): d is string => typeof d === "string").map((s) => JSON.parse(s) as unknown);
  }
}

/** A 250 ms frame (4000 samples, 8000 bytes) whose first byte is `n`. */
function frame(n: number): ArrayBuffer {
  const bytes = new Uint8Array(8000);
  bytes[0] = n;
  return bytes.buffer;
}

function harness(overrides: Partial<LiveSocketOptions> = {}) {
  const timers = new FakeTimers();
  const sockets: FakeSocket[] = [];
  const states: Array<[LiveSocketState, LiveOfflineReason | null]> = [];
  const segments: MeetingLiveSegmentMessage[] = [];
  const live = new LiveSocket({
    url: "wss://api.example.com/v1/organizations/org_1/meetings/mtg_1/live",
    token: "tok_abc",
    role: "writer",
    timers,
    createSocket: (url, protocols) => {
      const s = new FakeSocket(url, protocols);
      sockets.push(s);
      return s;
    },
    onState: (state, reason) => states.push([state, reason]),
    onSegment: (s) => segments.push(s),
    ...overrides,
  });
  return { live, timers, sockets, states, segments, last: () => sockets[sockets.length - 1]! };
}

// --- tests ----------------------------------------------------------------------

describe("liveSocketUrl / liveSocketProtocols", () => {
  it("turns the API's origin into the socket's", () => {
    expect(liveSocketUrl("https://api.example.com/", "org_1", "mtg_1", "writer")).toBe(
      "wss://api.example.com/v1/organizations/org_1/meetings/mtg_1/live",
    );
    expect(liveSocketUrl("http://localhost:8787", "org_1", "mtg_1", "viewer")).toBe(
      "ws://localhost:8787/v1/organizations/org_1/meetings/mtg_1/live?role=viewer",
    );
  });

  it("offers keeper.v1 and the token as bearer.<token>", () => {
    expect(liveSocketProtocols("tok_abc")).toEqual(["keeper.v1", "bearer.tok_abc"]);
  });
});

describe("LiveSocket — the writer", () => {
  it("connects with the protocols, buffers until ready, then sends frames in order", () => {
    const h = harness();
    h.live.open();
    expect(h.sockets).toHaveLength(1);
    expect(h.last().protocols).toEqual(["keeper.v1", "bearer.tok_abc"]);
    expect(h.last().binaryType).toBe("arraybuffer");
    expect(h.live.state).toBe("connecting");

    h.live.send(frame(1));
    h.live.send(frame(2));
    expect(h.live.bufferedMs).toBe(500);
    h.last().accept({ clockMs: 0 });
    expect(h.live.state).toBe("live");
    expect(h.states).toEqual([["live", null]]);
    // A new meeting: nothing lost, no resume.
    expect(h.last().texts).toEqual([]);
    expect(h.last().frames).toEqual([1, 2]);

    h.live.send(frame(3));
    expect(h.last().frames).toEqual([1, 2, 3]);
    expect(h.live.bufferedMs).toBe(0);
  });

  it("hands segments on", () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    const seg: MeetingLiveSegmentMessage = { type: "segment", seq: 500, startMs: 0, endMs: 4200, text: "Hello", source: "live" };
    h.last().say(seg);
    expect(h.segments).toEqual([seg]);
  });

  it("reconnects after a drop and resumes at the clock of its first unsent frame", () => {
    const h = harness();
    h.live.open();
    const first = h.last();
    first.accept({ clockMs: 0 });
    h.live.send(frame(1));
    h.live.send(frame(2));
    // The connection dies; the server heard only frame 1 (250 ms).
    first.drop(1006);
    expect(h.live.state).toBe("reconnecting");
    h.live.send(frame(3));
    h.live.send(frame(4));

    h.timers.advance(999);
    expect(h.sockets).toHaveLength(1);
    h.timers.advance(1);
    expect(h.sockets).toHaveLength(2);
    const second = h.last();
    second.accept({ clockMs: 250 });
    // Frames 1–2 went into the dead socket: 500 ms are gone; frame 3 starts there.
    expect(second.sent[0]).toBe(JSON.stringify({ type: "resume", offsetMs: 500 }));
    expect(second.frames).toEqual([3, 4]);
    expect(h.live.state).toBe("live");
    expect(h.states.map((s) => s[0])).toEqual(["live", "reconnecting", "live"]);
  });

  it("KV-2: says which source a frame holds when it changes, and again on a new connection", () => {
    const { live, timers, last } = harness();
    live.open();
    live.send(frame(1), "mic");
    last().accept();
    live.send(frame(2), "mic");
    live.send(frame(3), null);
    live.send(frame(4), "call");
    const source = (value: string | null) => JSON.stringify({ type: "source", source: value });
    expect(last().sent.map((d) => (typeof d === "string" ? d : new Uint8Array(d)[0]))).toEqual([source("mic"), 1, 2, source(null), 3, source("call"), 4]);
    last().drop(1006);
    timers.advance(1_000);
    last().accept({ clockMs: 1000 });
    live.send(frame(5), "call");
    expect(last().texts).toEqual([{ type: "source", source: "call" }]);
  });

  it("KV-2: a recording of one source says nothing about sources", () => {
    const { live, last } = harness();
    live.open();
    last().accept();
    live.send(frame(1));
    expect(last().texts).toEqual([]);
  });

  it("sends no resume when the server heard everything", () => {
    const h = harness();
    h.live.open();
    h.last().accept({ clockMs: 0 });
    h.live.send(frame(1));
    h.last().drop(1011);
    h.timers.advance(1_000);
    h.last().accept({ clockMs: 250 });
    expect(h.last().texts).toEqual([]);
  });

  it("counts the clock from the first ready (a resumed meeting's clock is not 0)", () => {
    const h = harness();
    h.live.open();
    h.last().accept({ clockMs: 90_000 });
    h.live.send(frame(1));
    h.live.send(frame(2));
    h.last().drop(1006);
    h.timers.advance(1_000);
    h.last().accept({ clockMs: 90_000 });
    expect(h.last().texts).toEqual([{ type: "resume", offsetMs: 90_500 }]);
  });

  it("backs off 1 s, 2 s, 5 s, 5 s, 5 s, then gives up (offline)", () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    h.last().drop(1006);
    const waits = [1_000, 2_000, 5_000, 5_000, 5_000];
    for (const [i, wait] of waits.entries()) {
      h.timers.advance(wait - 1);
      expect(h.sockets).toHaveLength(1 + i);
      h.timers.advance(1);
      expect(h.sockets).toHaveLength(2 + i);
      h.last().drop(1006);
    }
    expect(h.live.state).toBe("offline");
    expect(h.live.offlineReason).toBe("gave_up");
    h.timers.advance(60_000);
    expect(h.sockets).toHaveLength(6);
    // Offline: frames are no longer kept.
    h.live.send(frame(9));
    expect(h.live.bufferedMs).toBe(0);
  });

  it("starts the count again after a ready", () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    for (let round = 0; round < 3; round++) {
      h.last().drop(1006);
      h.timers.advance(1_000);
      h.last().drop(1006);
      h.timers.advance(2_000);
      h.last().accept();
    }
    expect(h.live.state).toBe("live");
  });

  it("is `unavailable` when it never got a ready (a refused upgrade closes with 1006)", () => {
    const h = harness();
    h.live.open();
    h.last().drop(1006);
    expect(h.live.state).toBe("connecting");
    for (const wait of [1_000, 2_000, 5_000, 5_000, 5_000]) {
      h.timers.advance(wait);
      h.last().drop(1006);
    }
    expect(h.live.state).toBe("offline");
    expect(h.live.offlineReason).toBe("unavailable");
    expect(h.sockets).toHaveLength(6);
  });

  it("closes and retries a socket that says nothing for 10 s", () => {
    const h = harness();
    h.live.open();
    h.timers.advance(10_000);
    expect(h.sockets[0]!.closedWith).toBe(1000);
    h.timers.advance(1_000);
    expect(h.sockets).toHaveLength(2);
  });

  it.each([
    [4401, "revoked"],
    [4403, "refused"],
    [4404, "refused"],
    [4002, "max_duration"],
    // KW-2: for good: a reconnect would only be refused.
    [4003, "participant_stopped"],
    // KW-3.
    [4005, "recording_refused"],
  ] as const)("stops trying on %i (%s)", (code, reason) => {
    const h = harness();
    h.live.open();
    h.last().accept();
    h.last().drop(code);
    expect(h.live.state).toBe("offline");
    expect(h.live.offlineReason).toBe(reason);
    h.timers.advance(60_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("ends on 4000 `stopped` (the meeting was stopped elsewhere)", () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    h.last().say({ type: "closed", reason: "stopped" });
    h.last().drop(4000);
    expect(h.live.state).toBe("ended");
    h.timers.advance(60_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("reconnects a writer the server closed for idling", () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    h.last().drop(4001);
    expect(h.live.state).toBe("reconnecting");
  });

  it("keeps at most 10 s of audio while reconnecting, dropping the oldest", () => {
    const h = harness();
    h.live.open();
    h.last().accept({ clockMs: 0 });
    h.last().drop(1006);
    for (let n = 0; n < 50; n++) h.live.send(frame(n));
    expect(h.live.bufferedMs).toBe(LIVE_BUFFER_MS);
    expect(h.live.producedMs).toBe(12_500);
    h.timers.advance(1_000);
    h.last().accept({ clockMs: 0 });
    // Frames 0–9 (2.5 s) were dropped: the clock skips them.
    expect(h.last().texts).toEqual([{ type: "resume", offsetMs: 2_500 }]);
    expect(h.last().frames).toEqual(Array.from({ length: 40 }, (_, i) => i + 10));
  });

  it("retries when the server says it already has a writer", () => {
    const h = harness();
    h.live.open();
    h.last().accept({ role: "viewer" });
    expect(h.sockets[0]!.closedWith).toBe(1000);
    expect(h.live.state).toBe("connecting");
    h.timers.advance(1_000);
    h.last().accept({ role: "writer" });
    expect(h.live.state).toBe("live");
  });

  it("on stop sends `stop`, waits for the server's close, and ends", async () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    h.live.send(frame(1));
    let done = false;
    const stopped = h.live.stop().then(() => (done = true));
    expect(h.last().texts).toEqual([{ type: "stop" }]);
    expect(h.last().sent.at(-1)).toBe(JSON.stringify({ type: "stop" }));
    // The last segment arrives before the close.
    h.last().say({ type: "segment", seq: 501, startMs: 0, endMs: 250, text: "Bye", source: "live" });
    expect(h.segments).toHaveLength(1);
    await Promise.resolve();
    expect(done).toBe(false);
    h.last().drop(4000);
    await stopped;
    expect(h.live.state).toBe("ended");
    // Nothing more goes out.
    h.live.send(frame(2));
    expect(h.last().frames).toEqual([1]);
    h.timers.advance(60_000);
    expect(h.sockets).toHaveLength(1);
  });

  it("on stop gives up waiting after 3 s and closes", async () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    const stopped = h.live.stop();
    h.timers.advance(3_000);
    await stopped;
    expect(h.last().closedWith).toBe(1000);
    expect(h.live.state).toBe("ended");
  });

  it("on stop while reconnecting cancels the retry and ends at once", async () => {
    const h = harness();
    h.live.open();
    h.last().accept();
    h.last().drop(1006);
    await h.live.stop();
    expect(h.live.state).toBe("ended");
    h.timers.advance(60_000);
    expect(h.sockets).toHaveLength(1);
  });
});

describe("LiveSocket — the viewer", () => {
  it("sends nothing and goes live on ready", () => {
    const h = harness({ role: "viewer", url: "wss://x/live?role=viewer" });
    h.live.open();
    h.live.send(frame(1));
    h.last().accept({ role: "viewer", clockMs: 12_000 });
    expect(h.live.state).toBe("live");
    expect(h.last().sent).toEqual([]);
  });

  it("goes offline when the session idles out, and stop() sends no `stop`", async () => {
    const h = harness({ role: "viewer" });
    h.live.open();
    h.last().accept({ role: "viewer" });
    h.last().drop(4001);
    expect(h.live.state).toBe("offline");
    expect(h.live.offlineReason).toBe("idle");

    const v = harness({ role: "viewer" });
    v.live.open();
    v.last().accept({ role: "viewer" });
    await v.live.stop();
    expect(v.last().sent).toEqual([]);
    expect(v.last().closedWith).toBe(1000);
    expect(v.live.state).toBe("ended");
  });
});
