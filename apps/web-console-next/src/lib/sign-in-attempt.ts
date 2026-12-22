/**
 * A sign-in that leaves for a provider comes back to /auth/callback with a
 * session in the address. Anybody can make such an address with a session of
 * their own and get somebody to follow it, who would then write in the wrong
 * account. So the address the provider returns to carries a random value that
 * only the tab which left has kept, and nothing else is taken for a sign-in.
 */

import { OAUTH_CALLBACK_PATH } from "./routes";

const PARAM = "attempt";

export function newAttempt(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Where the provider sends this attempt back to. */
export function callbackAddress(origin: string, attempt: string): string {
  return `${origin}${OAUTH_CALLBACK_PATH}?${PARAM}=${attempt}`;
}

/** Whether the address came from the attempt this tab kept. */
export function isThisAttempt(search: string, kept: string | null): boolean {
  return !!kept && new URLSearchParams(search).get(PARAM) === kept;
}
