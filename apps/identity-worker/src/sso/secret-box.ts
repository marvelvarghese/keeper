// keeper-teams KT-6: an identity provider's client secret, encrypted where it
// is stored: AES-256-GCM under SSO_ENCRYPTION_KEY, 64 hex characters. It is
// bound to its connection, so a value copied to another row does not open.
// The shape is pages-worker's `secret-box.ts`; the key is another one.

import type { Env } from "../env.js";

const KEY_RE = /^[0-9a-f]{64}$/i;
const PREFIX = "v1.";

export const hasSecretKey = (env: Env): boolean => KEY_RE.test(env.SSO_ENCRYPTION_KEY?.trim() ?? "");

async function keyOf(env: Env): Promise<CryptoKey> {
  const hex = env.SSO_ENCRYPTION_KEY?.trim() ?? "";
  if (!KEY_RE.test(hex)) throw new Error("SSO_ENCRYPTION_KEY is not set");
  const raw = Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const context = (iv: Uint8Array<ArrayBuffer>, where: string) => ({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(where) });

export async function sealSecret(env: Env, connectionId: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(context(iv, connectionId), await keyOf(env), new TextEncoder().encode(plain)));
  return PREFIX + btoa(String.fromCharCode(...iv, ...sealed));
}

/** Throws when it was not sealed with this key, for this connection. */
export async function openSecret(env: Env, connectionId: string, sealed: string): Promise<string> {
  const key = await keyOf(env);
  if (!sealed.startsWith(PREFIX)) throw new Error("not a sealed secret");
  const bytes = Uint8Array.from(atob(sealed.slice(PREFIX.length)), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt(context(bytes.slice(0, 12), connectionId), key, bytes.slice(12)));
}
