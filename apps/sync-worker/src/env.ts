import type { RoomRuntime } from "./room.js";

export interface Env {
  ENVIRONMENT: string;
  /** KC-1: one `PageRoom` per page, named by `roomName(org, page)`. */
  PAGE_ROOM?: DurableObjectNamespace;
  /** pages-worker: loads each document and merges each person's edits (design §1). */
  PAGES_WORKER?: Fetcher;
  /** Test seam: WebSocketPair, the 101 response and the clock (src/room.ts). */
  ROOM_RUNTIME?: RoomRuntime;
}
