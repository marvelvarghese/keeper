/**
 * The socket an answer comes on (keeper-chat KH-1's `…/chats/{id}/live`): it
 * only receives. The server gives a new socket the answer so far, so one that
 * drops just opens another; after `RECONNECT_DELAYS_MS` tries in a row, or when
 * the server says the answer is over, `onEnd` is told and the conversation is
 * read instead. Pure TypeScript, as live-socket.ts is.
 */

import { CHAT_LIVE_CLOSE_DONE, type ChatLiveServerMessage } from "@saas/contracts/chat";
import { liveSocketProtocols, RECONNECT_DELAYS_MS, type LiveTimers, type SocketFactory, type SocketLike } from "@/lib/meetings/live-socket";

export function chatSocketUrl(apiBase: string, orgId: string, chatId: string): string {
  const base = apiBase.replace(/\/+$/, "").replace(/^http(s?):/i, (_m, s: string) => `ws${s}:`);
  return `${base}/v1/organizations/${encodeURIComponent(orgId)}/chats/${encodeURIComponent(chatId)}/live`;
}

export interface ChatSocketOptions {
  url: string;
  token: string;
  createSocket: SocketFactory;
  timers?: LiveTimers;
  onEvent: (event: ChatLiveServerMessage) => void;
  /** `done`: the answer is over. `lost`: it could not be followed. */
  onEnd: (why: "done" | "lost") => void;
}

const realTimers: LiveTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class ChatSocket {
  private ws: SocketLike | null = null;
  private failures = 0;
  private timer: unknown = null;
  private over = false;

  constructor(private readonly options: ChatSocketOptions) {}

  open(): void {
    let ws: SocketLike;
    try {
      ws = this.options.createSocket(this.options.url, liveSocketProtocols(this.options.token));
    } catch {
      this.failed();
      return;
    }
    this.ws = ws;
    ws.onmessage = ({ data }) => {
      if (this.over || ws !== this.ws || typeof data !== "string") return;
      let event: ChatLiveServerMessage;
      try {
        event = JSON.parse(data) as ChatLiveServerMessage;
      } catch {
        return;
      }
      this.failures = 0;
      this.options.onEvent(event);
      if (event.type === "idle" || (event.type === "message" && event.message.status !== "running")) this.end("done");
    };
    ws.onclose = ({ code }) => {
      if (this.over || ws !== this.ws) return;
      if (code === CHAT_LIVE_CLOSE_DONE) this.end("done");
      else if (code >= 4400 && code < 4500) this.end("lost");
      else this.failed();
    };
    ws.onerror = () => undefined;
  }

  /** Follow it no longer. Nothing more is told. */
  close(): void {
    this.over = true;
    if (this.timer !== null) (this.options.timers ?? realTimers).clearTimeout(this.timer);
    this.timer = null;
    try {
      this.ws?.close(1000, "done");
    } catch {
      // Already closed.
    }
    this.ws = null;
  }

  private end(why: "done" | "lost"): void {
    if (this.over) return;
    this.close();
    this.options.onEnd(why);
  }

  private failed(): void {
    this.ws = null;
    const delay = RECONNECT_DELAYS_MS[this.failures];
    if (delay === undefined) return this.end("lost");
    this.failures += 1;
    this.timer = (this.options.timers ?? realTimers).setTimeout(() => {
      this.timer = null;
      if (!this.over) this.open();
    }, delay);
  }
}
