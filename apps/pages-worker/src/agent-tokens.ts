import { uuidFromPublicId, uuidToHex, type Uuid } from "@saas/db/ids";

const TOKEN_RE = /^kpa_([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return bytesToHex(new Uint8Array(digest));
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export interface GeneratedAgentToken {
  token: string;
  tokenHash: string;
  tokenPrefix: string;
}

/**
 * Generates a bearer token `kpa_<32hex id>.<43-char base64url secret>` for an
 * agent connection. Only `tokenHash` (SHA-256 hex of the secret) and
 * `tokenPrefix` (`kpa_<first 6 hex>`) are stored in D1.
 */
export async function generateAgentToken(connectionUuid: Uuid): Promise<GeneratedAgentToken> {
  const hex = uuidToHex(connectionUuid);
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const secret = bytesToBase64Url(random);
  const tokenHash = await sha256Hex(secret);
  return {
    token: `kpa_${hex}.${secret}`,
    tokenHash,
    tokenPrefix: `kpa_${hex.slice(0, 6)}`,
  };
}

export interface ParsedAgentToken {
  connectionUuid: Uuid;
  secret: string;
}

export function parseAgentToken(raw: string): ParsedAgentToken | null {
  const match = raw.match(TOKEN_RE);
  if (!match) return null;
  const connectionUuid = uuidFromPublicId(`agc_${match[1]!}`, "agc");
  if (!connectionUuid) return null;
  return { connectionUuid, secret: match[2]! };
}

export async function verifyAgentTokenSecret(
  secret: string,
  expectedHashHex: string,
): Promise<boolean> {
  const computed = await sha256Hex(secret);
  return constantTimeEqualHex(computed, expectedHashHex);
}
