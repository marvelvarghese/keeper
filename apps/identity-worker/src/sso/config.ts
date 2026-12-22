// keeper-teams KT-6: the addresses an identity provider is given, and the
// cookie that ties a sign-in to the browser that began it.

import type { Env } from "../env.js";
import { getRedirectBaseOrigin, isLocalEnv } from "../oauth/config.js";

/** How long a person has at their identity provider. */
export const SIGN_IN_MS = 10 * 60 * 1000;
/** How long the app has to follow the address it was given. */
export const TICKET_MS = 2 * 60 * 1000;

const PATH = "/v1/auth/sso";
export const SSO_ID_RE = /^sso_[0-9a-f]{32}$/;
export const DOMAIN_ID_RE = /^dom_[0-9a-f]{32}$/;

export function newId(prefix: "sso" | "dom"): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
}

export interface SsoUrls {
  begin: string;
  oidcCallback: string;
  samlAcs: string;
  /** The metadata's address, which is also our SAML entity id. */
  samlEntityId: string;
}

/** Null when this instance does not know its own public address. */
export function ssoUrls(env: Env, connectionId: string): SsoUrls | null {
  const base = getRedirectBaseOrigin(env);
  if (!base) return null;
  const at = `${base}${PATH}`;
  return {
    begin: `${at}/${connectionId}/begin`,
    oidcCallback: `${at}/oidc/${connectionId}/callback`,
    samlAcs: `${at}/saml/${connectionId}/acs`,
    samlEntityId: `${at}/saml/${connectionId}/metadata`,
  };
}

/** One cookie a sign-in, so two tabs can each have one on its way. */
const cookieName = (state: string) => `sp_sso_${state.replace(/[^\w-]/g, "").slice(0, 12)}`;

/**
 * A SAML provider answers with a form posted from its own site, and a browser
 * sends a cookie along with that only when it is `SameSite=None`.
 */
export function ssoCookie(env: Env, state: string, value: string, protocol: "oidc" | "saml"): string {
  const site = protocol === "saml" ? "SameSite=None; Secure" : `SameSite=Lax${isLocalEnv(env) ? "" : "; Secure"}`;
  return `${cookieName(state)}=${value}; HttpOnly; Path=${PATH}; Max-Age=${value ? SIGN_IN_MS / 1000 : 0}; ${site}`;
}

export function readSsoCookie(request: Request, state: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === cookieName(state)) return rest.join("=") || null;
  }
  return null;
}
