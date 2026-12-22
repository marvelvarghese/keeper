/**
 * KT-6: email domains and single sign-on, in words. Plain functions, so the
 * DOM-less suite tests them.
 */

import type { PublicSsoConnection, SsoProtocol } from "@saas/contracts/sso";
import { formatLastUsed } from "./agents";

export const PROTOCOL_LABELS: Record<SsoProtocol, string> = { oidc: "OpenID Connect", saml: "SAML" };

/** "OpenID Connect · On · Last sign-in 2h ago". */
export function connectionLine(c: Pick<PublicSsoConnection, "protocol" | "status" | "lastSignInAt">, now = new Date()): string {
  const status = { draft: "Not on yet", active: "On", disabled: "Off" }[c.status];
  const last = c.lastSignInAt ? `Last sign-in ${formatLastUsed(c.lastSignInAt, now).toLowerCase()}` : c.status === "active" ? "Nobody has signed in with it yet" : null;
  return [PROTOCOL_LABELS[c.protocol], status, last].filter(Boolean).join(" · ");
}

/** What a domain's row says beside its name. */
export function domainLine(d: { verifiedAt: string | null; recordMissingSince: string | null }): string {
  if (!d.verifiedAt) return "Not verified";
  return d.recordMissingSince ? "TXT record missing" : "Verified";
}

/** The certificates in what was pasted: every PEM block, or one bare base64 body. */
export function certificatesIn(text: string): string[] {
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  if (blocks) return blocks.map((b) => b.trim());
  const bare = text.trim();
  return bare ? [bare] : [];
}

interface ApiErrorLike {
  code?: string;
  message?: string;
  details?: unknown;
}

const SAID: Record<string, string> = {
  domain_record_not_found: "The TXT record isn't there yet. DNS can take a while to change; try again later.",
  domain_taken: "Another workspace has verified that domain.",
  public_email_domain: "Anyone can have an email there, so no workspace can own it.",
  another_connection_active: "Another connection is on. Turn it off first.",
  sso_not_configured: "OpenID Connect isn't set up on this Keeper instance. SAML is available.",
  identity_provider_unreachable: "Keeper couldn't read that issuer's settings. Check the address.",
  rate_limited: "Too many requests. Wait a minute and try again.",
};

/** One line for a change that was refused: the first field's own when it is about a field. */
export function ssoErrorLine(error: unknown, fallback: string): string {
  const e = (error ?? {}) as ApiErrorLike;
  if (e.code && SAID[e.code]) return SAID[e.code]!;
  const fields = (e.details as { fields?: Record<string, string[]> } | undefined)?.fields;
  const first = fields ? Object.entries(fields)[0] : undefined;
  if (first?.[1]?.[0]) return `${FIELD_LABELS[first[0]] ? `${FIELD_LABELS[first[0]]}: ` : ""}${first[1][0]}`;
  // The API's own sentences for what conflicts, or is not this person's to do.
  if ((e.code === "needs_working_connection" || e.code === "conflict" || e.code === "precondition_failed" || e.code === "forbidden") && e.message) return e.message;
  return fallback;
}

const FIELD_LABELS: Record<string, string> = {
  issuer: "Issuer",
  clientId: "Client ID",
  clientSecret: "Client secret",
  entityId: "Entity ID",
  ssoUrl: "Sign-in URL",
  certificates: "Certificate",
  name: "Name",
};
