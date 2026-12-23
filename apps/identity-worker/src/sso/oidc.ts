// keeper-teams KT-6 (design §5.3): signing in over OpenID Connect: the
// authorization code flow with PKCE, and the id_token checked here.
//
// The issuer is the one address a workspace gives that this Worker calls, and
// its discovery document names two more. `call` holds what that may reach:
// https on the usual port, a public name, no redirects, a small answer, soon.

import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";

const CALL_MS = 8000;
const ANSWER_MAX = 512 * 1024;
const SKEW_S = 120;
/** Signatures by a key of the provider's. Never `none`, never one made with a shared secret. */
const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

export interface Discovery {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  /** The provider takes the client's secret in the form only, not in a header. */
  secretInForm: boolean;
}

export interface OidcIdentity {
  subject: string;
  email: string | null;
  /** Whether the provider says it checked the address; undefined when it says nothing. */
  emailVerified: boolean | undefined;
  /** Google's word for the Workspace the account is in; a personal account has none. */
  hostedDomain: string | null;
  name: string | null;
}

/** An address this Worker may call or send a browser to, or null. */
export function publicHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return null;
  const host = url.hostname.replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host)) return null;
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|onion|invalid)$/.test(host)) return null;
  return raw;
}

/** What the provider answered, as JSON; null when it did not, or not as it should. */
async function call(raw: string, init: RequestInit = {}): Promise<Record<string, unknown> | null> {
  const url = publicHttpsUrl(raw);
  if (!url) return null;
  try {
    const res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(CALL_MS) });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as Uint8Array;
      size += chunk.byteLength;
      if (size > ANSWER_MAX) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      all.set(chunk, at);
      at += chunk.byteLength;
    }
    const body: unknown = JSON.parse(new TextDecoder().decode(all));
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The provider's own description, when it is one we can use and names the same issuer. */
export async function discover(issuer: string): Promise<Discovery | null> {
  const doc = await call(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
  if (!doc || doc.issuer !== issuer) return null;
  const authorizationEndpoint = publicHttpsUrl(doc.authorization_endpoint);
  const tokenEndpoint = publicHttpsUrl(doc.token_endpoint);
  const jwksUri = publicHttpsUrl(doc.jwks_uri);
  if (!authorizationEndpoint || !tokenEndpoint || !jwksUri) return null;
  const methods = doc.token_endpoint_auth_methods_supported;
  const secretInForm = Array.isArray(methods) && !methods.includes("client_secret_basic") && methods.includes("client_secret_post");
  return { authorizationEndpoint, tokenEndpoint, jwksUri, secretInForm };
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const randomToken = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

export async function authorizeUrl(
  discovery: Discovery,
  input: { clientId: string; redirectUri: string; state: string; nonce: string; verifier: string; email: string },
): Promise<string> {
  const url = new URL(discovery.authorizationEndpoint);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.verifier))));
  const params = {
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: "openid email profile",
    state: input.state,
    nonce: input.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    login_hint: input.email,
  };
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}

/** RFC 6749 §2.3.1: both halves are form-encoded before they are joined. */
const formEncoded = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

/** The id_token for a code; null when the provider would not give one. */
export async function exchangeCode(
  discovery: Discovery,
  input: { clientId: string; clientSecret: string; code: string; redirectUri: string; verifier: string },
): Promise<string | null> {
  const form = new URLSearchParams({ grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier });
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (discovery.secretInForm) {
    form.set("client_id", input.clientId);
    form.set("client_secret", input.clientSecret);
  } else {
    headers.authorization = `Basic ${btoa(`${formEncoded(input.clientId)}:${formEncoded(input.clientSecret)}`)}`;
  }
  const answer = await call(discovery.tokenEndpoint, { method: "POST", headers, body: form.toString() });
  return typeof answer?.id_token === "string" ? answer.id_token : null;
}

/** Who the id_token says this is; null unless every check of it holds. */
export async function verifyIdToken(discovery: Discovery, idToken: string, expected: { issuer: string; clientId: string; nonce: string }): Promise<OidcIdentity | null> {
  const keys = await call(discovery.jwksUri, { headers: { accept: "application/json" } });
  if (!keys || !Array.isArray(keys.keys)) return null;
  try {
    const { payload } = await jwtVerify(idToken, createLocalJWKSet(keys as unknown as JSONWebKeySet), {
      issuer: expected.issuer,
      audience: expected.clientId,
      algorithms: ALGORITHMS,
      clockTolerance: SKEW_S,
      requiredClaims: ["sub", "exp", "iat", "nonce"],
    });
    if (payload.nonce !== expected.nonce) return null;
    // For several audiences, the token has to say it was given to us.
    if (payload.azp !== undefined ? payload.azp !== expected.clientId : Array.isArray(payload.aud) && payload.aud.length > 1) return null;
    if (typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 512) return null;
    return {
      subject: payload.sub,
      email: typeof payload.email === "string" ? payload.email.trim() : null,
      emailVerified: payload.email_verified === undefined ? undefined : payload.email_verified === true || payload.email_verified === "true",
      hostedDomain: typeof payload.hd === "string" ? payload.hd : null,
      name: typeof payload.name === "string" ? payload.name.trim().slice(0, 120) || null : null,
    };
  } catch {
    return null;
  }
}
