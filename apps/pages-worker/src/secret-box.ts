// keeper-automation KU-6: secrets a workspace gives Keeper (a Slack webhook's
// URL), encrypted where they are stored: AES-256-GCM with KEEPER_SECRET_KEY,
// 64 hex characters that the deploy makes once. Each is bound to its place
// (`where`), so a value copied to another row or workspace does not open.

import type { Env } from "./env.js";

const KEY_RE = /^[0-9a-f]{64}$/i;
const PREFIX = "v1.";

/** KEEPER_SECRET_KEY is missing or is not a key: nothing can be stored or read. */
export class NoSecretKey extends Error {}

async function keyOf(env: Env): Promise<CryptoKey> {
  const hex = env.KEEPER_SECRET_KEY?.trim() ?? "";
  if (!KEY_RE.test(hex)) throw new NoSecretKey("KEEPER_SECRET_KEY is not set");
  const raw = Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const context = (iv: Uint8Array<ArrayBuffer>, where: string): AesGcmParams => ({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(where) });

export async function sealSecret(env: Env, where: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(context(iv, where), await keyOf(env), new TextEncoder().encode(plain)));
  return PREFIX + btoa(String.fromCharCode(...iv, ...sealed));
}

/** Throws when it was not sealed with this key, for this place. */
export async function openSecret(env: Env, where: string, sealed: string): Promise<string> {
  const key = await keyOf(env);
  if (!sealed.startsWith(PREFIX)) throw new Error("not a sealed secret");
  const bytes = Uint8Array.from(atob(sealed.slice(PREFIX.length)), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt(context(bytes.slice(0, 12), where), key, bytes.slice(12)));
}
