// What the mail handlers need from a provider (keeper-followup KX-3): the
// consent, the tokens, and one send. There is nothing here that reads mail.

import type { MailProviderId } from "@saas/contracts/mail";
import type { CalendarTokenResult, FetchLike } from "../calendar/provider.js";

export interface Mail {
  from: string;
  to: readonly string[];
  subject: string;
  /** Plain text. */
  body: string;
}

export type SendResult =
  | "sent"
  /** Certainly not sent: a new token may do; only connecting again may; too many for now; or not this message. */
  | "unauthorized"
  | "forbidden"
  | "limit"
  | "refused"
  /** It was asked, and did not say. */
  | "unknown";

export interface MailProvider {
  id: MailProviderId;
  /** Who the member signs in with, for messages. */
  company: string;
  authorizeUrl(state: string, codeChallenge: string): string;
  exchangeCode(fetchImpl: FetchLike, code: string, codeVerifier: string, now: Date): Promise<CalendarTokenResult>;
  refresh(fetchImpl: FetchLike, refreshToken: string, now: Date): Promise<CalendarTokenResult>;
  canSend(scopes: string[] | null): boolean;
  /** The account's address, out of its ID token's claims. */
  address(claims: Record<string, unknown>): unknown;
  send(fetchImpl: FetchLike, accessToken: string, mail: Mail): Promise<SendResult>;
}

/**
 * An ID token's claims. It came from the token endpoint over TLS, in answer to
 * our own request, so its signature has nothing to add (OpenID Connect Core
 * 3.1.3.7), and it is used to show an address, not to sign anyone in.
 */
export function idTokenClaims(token: string | null | undefined): Record<string, unknown> {
  try {
    const part = token!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(part), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return claims && typeof claims === "object" && !Array.isArray(claims) ? (claims as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * One request that sends. An answer that says no is a no; silence, a redirect
 * or the provider's own trouble says nothing of what it did first.
 */
export async function sendRequest(fetchImpl: FetchLike, url: string, accessToken: string, body: unknown, no: (status: number, reason: string) => SendResult): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetchImpl(url, { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
  } catch {
    return "unknown";
  }
  if (res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return "sent";
  }
  if (res.status < 400 || res.status >= 500 || res.status === 408) return "unknown";
  if (res.status === 401) return "unauthorized";
  if (res.status === 429) return "limit";
  let reason = "";
  try {
    const { error } = (await res.json()) as { error?: { code?: unknown; errors?: { reason?: unknown }[] } };
    reason = String(error?.errors?.[0]?.reason ?? error?.code ?? "");
  } catch {
    // The status has to do.
  }
  return no(res.status, reason);
}
