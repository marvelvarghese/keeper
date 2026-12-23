// keeper-sharing KS-6 (review H1, L1): a list that filters pages through the
// access function after reading them stops at the last row it read, which may
// be a page the caller cannot open. A plain cursor (base64 JSON) would hand
// over that page's id, and in the library's title order its title. So the
// cursors of the tree, the library, the trash and search are sealed: AES-GCM under a
// key derived from the worker's secret, bound to the workspace and the list,
// so one reveals nothing and is good only where it was issued.

import type { Env } from "./env.js";

const PREFIX = "c1.";
const keys = new Map<string, Promise<CryptoKey>>();

function keyFor(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(`keeper-pages-cursor:v1:${secret}`))
      .then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
    keys.set(secret, key);
  }
  return key;
}

function toB64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(raw: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const s = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * The cursor `plain` sealed for `list` in the workspace, or null when the
 * worker has no secret (the list then ends at this page: never a plain cursor).
 */
export async function sealCursor(env: Env, orgId: string, list: string, plain: string): Promise<string | null> {
  if (!env.FILE_URL_SECRET) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`${orgId}:${list}`) },
      await keyFor(env.FILE_URL_SECRET),
      new TextEncoder().encode(plain),
    ),
  );
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return PREFIX + toB64Url(out);
}

/** The plain cursor inside `raw`, or null when it was not sealed here for this list. */
export async function openCursor(env: Env, orgId: string, list: string, raw: string): Promise<string | null> {
  if (!env.FILE_URL_SECRET || !raw.startsWith(PREFIX) || raw.length > 8192) return null;
  const bytes = fromB64Url(raw.slice(PREFIX.length));
  if (!bytes || bytes.length < 12 + 16) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(`${orgId}:${list}`) },
      await keyFor(env.FILE_URL_SECRET),
      bytes.slice(12),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/**
 * Replaces a sealed `cursor` query parameter with the plain cursor inside it,
 * for the list's own decoder. False when there is one and it does not open.
 */
export async function unsealCursorParam(env: Env, orgId: string, list: string, url: URL): Promise<boolean> {
  const raw = url.searchParams.get("cursor");
  if (raw === null) return true;
  const plain = await openCursor(env, orgId, list, raw);
  if (plain === null) return false;
  url.searchParams.set("cursor", plain);
  return true;
}
