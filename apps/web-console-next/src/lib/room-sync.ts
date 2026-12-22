/**
 * The live room client for one page (keeper-collab KC-3, design §3).
 *
 *   ticket (POST …/room-ticket) ─▶ socket (GET …/room?ticket=) ─▶ sync step 1 ⇄ step 2
 *        ▲                                                        │
 *        └──── a fresh ticket per reconnect (1 s, 2 s, 4 s … 30 s) ◀┘ closed
 *
 * It speaks y-protocols as the room does (apps/sync-worker): sync frames for
 * the document and awareness frames for presence and cursors. Local edits go
 * out at once; what comes in is applied with REMOTE_ORIGIN, so neither this
 * client nor the HTTP loop sends it back.
 *
 * It does not decide the save path. It tells its owner (use-doc-sync.ts) when
 * it is live, and when to fall back to HTTP saves: no ticket, a socket that
 * does not open within 5 s, or three drops within a minute. The owner retries
 * the room 60 s later. A close that says the person may not edit
 * (4403, 4409, 4422) ends the client for good, with the reason.
 *
 * Pure TypeScript: the ticket, the socket and the clock are passed in, so the
 * tests drive it with fakes.
 */

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { REMOTE_ORIGIN } from "./doc-sync";

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_AUTH = 2;

/** The room's close codes (`ROOM_CLOSE_CODES` in @saas/contracts/pages). */
const CLOSE_FORBIDDEN = 4403;
const CLOSE_SCHEMA_TOO_NEW = 4409;
const CLOSE_REFUSED = 4422;

/** The origin awareness changes from the room are applied with. */
export const ROOM_AWARENESS_ORIGIN = "keeper.room";

/** The part of a browser WebSocket the client uses. */
export interface RoomSocket {
  binaryType: string;
  readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface RoomTicket {
  ticket: string;
  /** The socket's path on the API origin. */
  url: string;
  write: boolean;
}

export interface RoomClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

/** Why the client gave the room up for now: the owner saves over HTTP and tries again later. */
export type RoomFallbackReason = "no-ticket" | "no-open" | "drops";

/** Why the room will not take this person's edits at all. */
export type RoomEndReason = "forbidden" | "schema" | "refused";

export interface RoomSyncOptions {
  /** Asks the edge for a ticket. Rejects when none can be had. */
  getTicket(): Promise<RoomTicket>;
  /** Opens a socket at the ticket's path (the owner adds the API origin and the ticket). */
  openSocket(ticket: RoomTicket): RoomSocket;
  clock?: RoomClock;
  /** The socket is open and the first sync is done: edits are live. */
  onLive?: () => void;
  /** The socket closed and the client is reconnecting: edits are not live meanwhile. */
  onDown?: () => void;
  /** Saves should go over HTTP for now. */
  onFallback?: (reason: RoomFallbackReason) => void;
  /** The room said this person may not edit the page. */
  onEnd?: (reason: RoomEndReason) => void;
  /** The ticket or the room said the socket is read-only. */
  onReadOnly?: () => void;
}

export const OPEN_TIMEOUT_MS = 5_000;
export const DROP_WINDOW_MS = 60_000;
export const MAX_DROPS = 3;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

const OPEN = 1;

const realClock: RoomClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export type RoomState = "idle" | "connecting" | "live" | "fallback" | "ended" | "disposed";

export class RoomSync {
  private readonly clock: RoomClock;
  private socket: RoomSocket | null = null;
  private stateValue: RoomState = "idle";
  private openTimer: unknown = null;
  private reconnectTimer: unknown = null;
  private attempts = 0;
  private drops: number[] = [];
  private synced = false;
  private readOnlyTold = false;

  constructor(
    private readonly doc: Y.Doc,
    readonly awareness: awarenessProtocol.Awareness,
    private readonly options: RoomSyncOptions,
  ) {
    this.clock = options.clock ?? realClock;
    doc.on("update", this.onDocUpdate);
    awareness.on("update", this.onAwarenessUpdate);
  }

  get state(): RoomState {
    return this.stateValue;
  }

  /** Whether edits travel through the room right now. */
  get live(): boolean {
    return this.stateValue === "live";
  }

  /** Start (or, after a fallback, start again): a fresh ticket, a new socket. */
  start(): void {
    if (this.stateValue === "disposed" || this.stateValue === "ended") return;
    if (this.stateValue === "connecting" || this.stateValue === "live") return;
    this.drops = [];
    this.attempts = 0;
    void this.connect();
  }

  dispose(): void {
    if (this.stateValue === "disposed") return;
    this.stateValue = "disposed";
    this.clearTimers();
    this.doc.off("update", this.onDocUpdate);
    this.awareness.off("update", this.onAwarenessUpdate);
    this.forgetOthers();
    this.closeSocket(1000, "closed");
  }

  // --- connecting -------------------------------------------------------------

  private async connect(): Promise<void> {
    this.stateValue = "connecting";
    let ticket: RoomTicket;
    try {
      ticket = await this.options.getTicket();
    } catch {
      if (this.isGone()) return;
      this.fallback("no-ticket");
      return;
    }
    if (this.isGone()) return;
    if (!ticket.write) this.tellReadOnly();

    let socket: RoomSocket;
    try {
      socket = this.options.openSocket(ticket);
    } catch {
      this.fallback("no-open");
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.synced = false;
    this.openTimer = this.clock.setTimeout(() => {
      this.openTimer = null;
      if (this.socket !== socket || socket.readyState === OPEN) return;
      this.detach(socket);
      try {
        socket.close();
      } catch {
        // Never opened.
      }
      this.fallback("no-open");
    }, OPEN_TIMEOUT_MS);

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.clearOpenTimer();
      // Our step 1: the room answers with what we lack, then asks for what it lacks.
      this.send(this.frame(MESSAGE_SYNC, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
      if (this.awareness.getLocalState() !== null) {
        this.send(this.awarenessFrame([this.doc.clientID]));
      }
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.onMessage(event.data);
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.onClose(event.code);
    };
    socket.onerror = () => {
      // A close follows; it decides.
    };
  }

  private onMessage(data: unknown): void {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data instanceof Uint8Array ? data : null;
    if (!bytes) return;
    const decoder = decoding.createDecoder(bytes);
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      const kind = syncProtocol.readSyncMessage(decoder, encoder, this.doc, REMOTE_ORIGIN);
      if (encoding.length(encoder) > 1) this.send(encoding.toUint8Array(encoder));
      // The room's step 2 means we hold what it holds: edits are live from here.
      if (kind === syncProtocol.messageYjsSyncStep2 && !this.synced) {
        this.synced = true;
        this.stateValue = "live";
        this.attempts = 0;
        this.options.onLive?.();
      }
    } else if (type === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), ROOM_AWARENESS_ORIGIN);
    } else if (type === MESSAGE_AUTH) {
      // [2, 0, "read-only"]: our edits are dropped.
      this.tellReadOnly();
    }
  }

  private onClose(code: number): void {
    this.clearOpenTimer();
    this.socket = null;
    this.forgetOthers();
    if (this.isGone()) return;
    const wasLive = this.stateValue === "live";
    this.stateValue = "connecting";
    if (wasLive) this.options.onDown?.();
    if (code === CLOSE_FORBIDDEN) return this.end("forbidden");
    if (code === CLOSE_SCHEMA_TOO_NEW) return this.end("schema");
    if (code === CLOSE_REFUSED) return this.end("refused");

    const now = this.clock.now();
    this.drops = [...this.drops.filter((t) => now - t < DROP_WINDOW_MS), now];
    if (this.drops.length >= MAX_DROPS) {
      this.fallback("drops");
      return;
    }
    this.stateValue = "connecting";
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.attempts);
    this.attempts += 1;
    this.reconnectTimer = this.clock.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isGone()) void this.connect();
    }, delay);
  }

  private fallback(reason: RoomFallbackReason): void {
    this.clearTimers();
    this.closeSocket(1000, "fallback");
    this.stateValue = "fallback";
    this.options.onFallback?.(reason);
  }

  private end(reason: RoomEndReason): void {
    this.clearTimers();
    this.stateValue = "ended";
    this.options.onEnd?.(reason);
  }

  private tellReadOnly(): void {
    if (this.readOnlyTold) return;
    this.readOnlyTold = true;
    this.options.onReadOnly?.();
  }

  private isGone(): boolean {
    return this.stateValue === "disposed" || this.stateValue === "ended";
  }

  // --- sending ----------------------------------------------------------------

  private readonly onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === REMOTE_ORIGIN) return;
    // Before the first sync, the room gets these with our step 2 instead.
    if (!this.synced) return;
    this.send(
      this.frame(MESSAGE_SYNC, (e) => {
        syncProtocol.writeUpdate(e, update);
      }),
    );
  };

  private readonly onAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin === ROOM_AWARENESS_ORIGIN) return;
    const changed = [...changes.added, ...changes.updated, ...changes.removed];
    if (changed.length > 0) this.send(this.awarenessFrame(changed));
  };

  private frame(type: number, write: (encoder: encoding.Encoder) => void): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, type);
    write(encoder);
    return encoding.toUint8Array(encoder);
  }

  private awarenessFrame(clients: number[]): Uint8Array {
    return this.frame(MESSAGE_AWARENESS, (e) =>
      encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, clients)),
    );
  }

  private send(message: Uint8Array): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return;
    try {
      socket.send(message);
    } catch {
      // Closing; onclose decides what next.
    }
  }

  // --- tidying ----------------------------------------------------------------

  /** Everyone else's presence goes with the socket. */
  private forgetOthers(): void {
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    if (others.length > 0) awarenessProtocol.removeAwarenessStates(this.awareness, others, ROOM_AWARENESS_ORIGIN);
  }

  private detach(socket: RoomSocket): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    if (this.socket === socket) this.socket = null;
  }

  private closeSocket(code: number, reason: string): void {
    const socket = this.socket;
    if (!socket) return;
    this.detach(socket);
    try {
      socket.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  private clearOpenTimer(): void {
    if (this.openTimer !== null) this.clock.clearTimeout(this.openTimer);
    this.openTimer = null;
  }

  private clearTimers(): void {
    this.clearOpenTimer();
    if (this.reconnectTimer !== null) this.clock.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}

/** Eight colours for people, picked by a hash of their id; each holds AA contrast as a 24px circle's fill under white text. */
export const PRESENCE_COLOURS = [
  "#2563eb",
  "#7c3aed",
  "#c026d3",
  "#db2777",
  "#dc2626",
  "#c2410c",
  "#047857",
  "#0e7490",
] as const;

export function presenceColour(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0;
  return PRESENCE_COLOURS[hash % PRESENCE_COLOURS.length]!;
}

/** Someone in the room, as the presence bar shows them. */
export interface Present {
  /** usr_… or agc_…; the awareness client id when a state names nobody. */
  key: string;
  name: string;
  colour: string;
  agent: boolean;
}

/**
 * Who else is in the room, one entry per person or agent (two tabs of one
 * person are one entry), in the order they appeared, without `selfId`.
 */
export function presentPeople(states: Map<number, Record<string, unknown>>, selfClientId: number, selfId: string | null): Present[] {
  const seen = new Map<string, Present>();
  for (const [clientId, state] of states) {
    if (clientId === selfClientId) continue;
    const user = (state.user ?? null) as { name?: unknown; color?: unknown; agent?: unknown; id?: unknown } | null;
    const keeper = (state.keeper ?? null) as { userId?: unknown } | null;
    if (!user) continue;
    const id =
      typeof keeper?.userId === "string" ? keeper.userId : typeof user.id === "string" ? user.id : `client:${clientId}`;
    if (selfId && id === selfId) continue;
    if (seen.has(id)) continue;
    seen.set(id, {
      key: id,
      name: typeof user.name === "string" && user.name.trim() ? user.name.trim().slice(0, 80) : "Someone",
      colour: typeof user.color === "string" && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : presenceColour(id),
      agent: user.agent === true,
    });
  }
  return [...seen.values()];
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0]![0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1]![0] ?? "") : "";
  return (first + last).toUpperCase();
}
