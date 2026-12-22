// The room's wire protocol (keeper-collab design §1): y-protocols frames, as
// y-websocket speaks them, so a standard client can join.
//
//   [0, sync message]        y-protocols/sync: step 1, step 2, update
//   [1, awareness update]    y-protocols/awareness
//   [2, 0, reason]           auth "permission denied": sent once to a
//                            read-only socket whose frame carried an update
//
// The room keeps no `Awareness` instance: that class runs a timer, and the
// object must hold none so it can hibernate. It relays awareness frames as
// they come, and reads only the client ids and clocks out of them, to say
// "gone" for a socket's clients when it closes.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_AUTH = 2;

export const SYNC_STEP_1 = 0;
export const SYNC_STEP_2 = 1;
export const SYNC_UPDATE = 2;

/** y-protocols' auth message type for a refusal. */
const AUTH_PERMISSION_DENIED = 0;

/** A frame past this is refused: a Durable Object WebSocket message is at most 1 MiB. */
export const MAX_FRAME_BYTES = 1_048_576;

/** Close codes the room uses. 4403 is the one the design names. */
export const ROOM_CLOSE_CODES = {
  /** The person can no longer open the page (a flush or the load answered 404). */
  FORBIDDEN: 4403,
  /** The page was written by a newer editor than this person's (409 schema_too_new). */
  SCHEMA_TOO_NEW: 4409,
  /** pages-worker refused this person's edits for good (413, 422): they cannot be saved. */
  REFUSED: 4422,
  /** A frame the room cannot read. */
  BAD_FRAME: 4400,
} as const;

export function readOnlyMessage(): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AUTH);
  encoding.writeVarUint(encoder, AUTH_PERMISSION_DENIED);
  encoding.writeVarString(encoder, "read-only");
  return encoding.toUint8Array(encoder);
}

export function syncMessage(write: (encoder: encoding.Encoder) => void): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  write(encoder);
  return encoding.toUint8Array(encoder);
}

export function updateMessage(update: Uint8Array): Uint8Array {
  return syncMessage((encoder) => {
    encoding.writeVarUint(encoder, SYNC_UPDATE);
    encoding.writeVarUint8Array(encoder, update);
  });
}

/** One client's entry in an awareness update. */
export interface AwarenessEntry {
  clientId: number;
  clock: number;
  /** The state as JSON text; `"null"` means the client left. */
  state: string;
}

/** Reads an awareness update (the payload after the message type). Throws on a malformed one. */
export function readAwarenessUpdate(update: Uint8Array): AwarenessEntry[] {
  const decoder = decoding.createDecoder(update);
  const count = decoding.readVarUint(decoder);
  const entries: AwarenessEntry[] = [];
  for (let i = 0; i < count; i++) {
    const clientId = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    const state = decoding.readVarString(decoder);
    entries.push({ clientId, clock, state });
  }
  return entries;
}

export function awarenessMessage(entries: readonly AwarenessEntry[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
  const inner = encoding.createEncoder();
  encoding.writeVarUint(inner, entries.length);
  for (const entry of entries) {
    encoding.writeVarUint(inner, entry.clientId);
    encoding.writeVarUint(inner, entry.clock);
    encoding.writeVarString(inner, entry.state);
  }
  encoding.writeVarUint8Array(encoder, encoding.toUint8Array(inner));
  return encoding.toUint8Array(encoder);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
