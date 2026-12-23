// The platform a `Conversation` runs on, in Node: sockets, storage and an alarm
// that fires when a test says so. For the loop's tests and the quality set.

import type { ChatLiveServerMessage, ChatPart, PublicChatMessage } from "@saas/contracts/chat";
import type { LiveRuntime } from "@meetings-worker/live/session";

export class FakeSocket {
  sent: ChatLiveServerMessage[] = [];
  closed: number | null = null;
  send(data: string): void {
    if (this.closed !== null) throw new Error("closed");
    this.sent.push(JSON.parse(data) as ChatLiveServerMessage);
  }
  close(code: number): void {
    this.closed ??= code;
  }
  /** What the member sees: each `message` replaces, each `text` adds. */
  get shown(): PublicChatMessage | null {
    let message: PublicChatMessage | null = null;
    for (const event of this.sent) {
      if (event.type === "message") message = event.message;
      if (event.type === "text" && message) {
        const last = message.parts[message.parts.length - 1];
        const parts: ChatPart[] = last?.type === "text" ? [...message.parts.slice(0, -1), { type: "text", text: last.text + event.text }] : [...message.parts, { type: "text", text: event.text }];
        message = { ...message, parts };
      }
    }
    return message;
  }
}

export class FakeState {
  sockets: FakeSocket[] = [];
  data = new Map<string, unknown>();
  alarm: number | null = null;
  storage = {
    get: <T>(key: string) => Promise.resolve(structuredClone(this.data.get(key)) as T | undefined),
    put: (key: string | Record<string, unknown>, value?: unknown) => {
      for (const [k, v] of typeof key === "string" ? [[key, value] as const] : Object.entries(key)) this.data.set(k, structuredClone(v));
      return Promise.resolve();
    },
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve(new Map([...this.data].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)]))),
    deleteAll: () => {
      this.data.clear();
      return Promise.resolve();
    },
    setAlarm: (at: number) => {
      this.alarm = at;
      return Promise.resolve();
    },
    deleteAlarm: () => {
      this.alarm = null;
      return Promise.resolve();
    },
  };
  acceptWebSocket(ws: FakeSocket): void {
    this.sockets.push(ws);
  }
  getWebSockets(): FakeSocket[] {
    return this.sockets.filter((s) => s.closed === null);
  }
}

export const runtime: LiveRuntime = {
  pair: () => ({ client: new FakeSocket() as unknown as WebSocket, server: new FakeSocket() as unknown as WebSocket }),
  upgrade: (client, protocol) => ({ status: 101, webSocket: client, headers: new Headers(protocol ? { "sec-websocket-protocol": protocol } : {}) }) as unknown as Response,
  now: () => Date.now(),
  setTimer: () => () => undefined,
};
