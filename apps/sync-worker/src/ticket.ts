// Room tickets (keeper-collab KC-2, design §2). A browser cannot set
// `Authorization` on `new WebSocket(url)`, and a 30-day session token must not
// ride in a URL. So the app first asks for a ticket over an ordinary bearer
// request, then opens the socket with `?ticket=`. A ticket is
//
//   base64url(payload) "." base64url(HMAC-SHA256(ROOM_TICKET_SECRET, base64url(payload)))
//
// bound to one person, one page and their write access, dead in 60 seconds,
// and single use: the room records each nonce until the ticket's expiry and
// refuses a second use. One that reaches a log is useless.

export const TICKET_TTL_MS = 60_000;

export interface TicketPayload {
  v: 1;
  /** The person, `usr_…`. */
  sub: string;
  email: string | null;
  /** The organization and page, as the public ids in the path. */
  org: string;
  page: string;
  /** Whether the person may edit the page (pages-worker's page.update), when the ticket was made. */
  write: boolean;
  /** The app's editor schema version (KB-1). */
  sv: number;
  /** Expiry, ms since the epoch. */
  exp: number;
  /** 128 random bits, hex: what makes the ticket single use. */
  nonce: string;
}

export type TicketError = "malformed" | "bad_signature" | "expired";

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signTicket(secret: string, payload: TicketPayload): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(body)));
  return `${body}.${toBase64Url(signature)}`;
}

function isPayload(value: unknown): value is TicketPayload {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    p.v === 1 &&
    typeof p.sub === "string" &&
    (p.email === null || typeof p.email === "string") &&
    typeof p.org === "string" &&
    typeof p.page === "string" &&
    typeof p.write === "boolean" &&
    typeof p.sv === "number" &&
    Number.isSafeInteger(p.sv) &&
    typeof p.exp === "number" &&
    typeof p.nonce === "string" &&
    /^[0-9a-f]{32}$/.test(p.nonce)
  );
}

/** Checks the signature (in constant time, by `crypto.subtle.verify`), then the shape, then the expiry. */
export async function verifyTicket(
  secret: string,
  ticket: string,
  now: number,
): Promise<{ ok: true; payload: TicketPayload } | { ok: false; error: TicketError }> {
  if (ticket.length > 2048) return { ok: false, error: "malformed" };
  const parts = ticket.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, error: "malformed" };
  const signature = fromBase64Url(parts[1]);
  if (!signature) return { ok: false, error: "malformed" };
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), signature, encoder.encode(parts[0]));
  if (!valid) return { ok: false, error: "bad_signature" };
  const body = fromBase64Url(parts[0]);
  if (!body) return { ok: false, error: "malformed" };
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ok: false, error: "malformed" };
  }
  if (!isPayload(payload)) return { ok: false, error: "malformed" };
  if (payload.exp <= now) return { ok: false, error: "expired" };
  return { ok: true, payload };
}
