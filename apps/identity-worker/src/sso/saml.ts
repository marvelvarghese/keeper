// keeper-teams KT-6 (design §5.3): signing in over SAML 2.0. The signatures,
// conditions and audience are @node-saml/node-saml's to check; Keeper verifies
// no XML signature itself (risk KT-B). What the library only warns about, or
// leaves alone, is refused here: a DOCTYPE, SHA-1, an answer addressed
// elsewhere (`Destination`), and an assertion meant for elsewhere (`Recipient`).
//
// Loaded only when a SAML sign-in needs it: it is most of this Worker's size.

import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import { DOMParser } from "@xmldom/xmldom";

const SKEW_MS = 2 * 60 * 1000;
const BEARER = "urn:oasis:names:tc:SAML:2.0:cm:bearer";
/** Base64 characters: an answer with a person's name and email is a few thousand. */
const RESPONSE_MAX = 256 * 1024;

export interface SamlSettings {
  /** Our entity id: the address of our metadata. */
  spEntityId: string;
  acsUrl: string;
  idpEntityId: string;
  idpSsoUrl: string;
  certificates: string[];
}

export interface SamlRequest {
  id: string;
  /** When we sent it. */
  at: string;
}

/** Remembers an assertion until it expires; false when it was seen before. */
export type KeepAssertion = (id: string, expiresAt: Date) => Promise<boolean>;

function client(settings: SamlSettings, request: SamlRequest, keep: KeepAssertion): SAML {
  let open = true;
  const known = async (id: string | null) => (open && id === request.id ? request.at : null);
  const take = async (id: string | null) => {
    const at = await known(id);
    if (at) open = false;
    return at;
  };
  return new SAML({
    issuer: settings.spEntityId,
    audience: settings.spEntityId,
    callbackUrl: settings.acsUrl,
    entryPoint: settings.idpSsoUrl,
    idpIssuer: settings.idpEntityId,
    idpCert: settings.certificates,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: true,
    acceptedClockSkewMs: SKEW_MS,
    validateInResponseTo: ValidateInResponseTo.always,
    rejectReplayedAssertions: true,
    disableRequestedAuthnContext: true,
    identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    generateUniqueId: () => request.id,
    // The one request this answer may be to; the row it came from is gone already.
    cacheProvider: {
      saveAsync: async (_id, value) => ({ value, createdAt: Date.now() }),
      getAsync: known,
      consumeAsync: take,
      removeAsync: async (id) => ((await take(id)) ? id : null),
      saveIfAbsentAsync: (id, _value, expiresAtMs) => keep(id, new Date(expiresAtMs)),
    },
  });
}

/** Where to send the browser with our request. */
export async function samlRequestUrl(settings: SamlSettings, request: SamlRequest, relayState: string): Promise<string> {
  return client(settings, request, async () => false).getAuthorizeUrlAsync(relayState, undefined, {});
}

/** The NameID of an answer that passes every check; null for any other. */
export async function verifySamlResponse(settings: SamlSettings, request: SamlRequest, encoded: string, keep: KeepAssertion): Promise<string | null> {
  if (!encoded || encoded.length > RESPONSE_MAX) return null;
  try {
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(encoded.replace(/\s+/g, "")), (c) => c.charCodeAt(0)));
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || /xmldsig#(?:rsa-|dsa-|hmac-)?sha1\b/i.test(xml)) return null;

    const { profile } = await client(settings, request, keep).validatePostResponseAsync({ SAMLResponse: encoded });
    if (!profile || typeof profile.nameID !== "string") return null;

    // The root element is what the response's signature was checked over.
    const root = new DOMParser().parseFromString(xml, "text/xml").documentElement;
    if (root?.getAttribute("Destination") !== settings.acsUrl) return null;
    if (!meantForUs(profile.getAssertion?.(), settings.acsUrl)) return null;
    return profile.nameID.trim();
  } catch {
    return null;
  }
}

/** Every way the (verified) assertion may be confirmed is a bearer's, at our address. */
function meantForUs(parsed: unknown, acsUrl: string): boolean {
  type Node = { $?: Record<string, string> } & Record<string, unknown>;
  const list = (value: unknown): Node[] => (Array.isArray(value) ? (value as Node[]) : []);
  const assertion = (parsed as { Assertion?: Node } | undefined)?.Assertion;
  const confirmations = list(list(assertion?.Subject)[0]?.SubjectConfirmation);
  return (
    confirmations.length > 0 &&
    confirmations.every((c) => {
      const data = list(c.SubjectConfirmationData);
      return c.$?.Method === BEARER && data.length === 1 && data[0]!.$?.Recipient === acsUrl && !!data[0]!.$?.NotOnOrAfter;
    })
  );
}
