import { oauthErrorMessage, offersEmailCode, signInErrorMessage } from "@web-console-next/lib/auth-errors";
import { callbackAddress, isThisAttempt, newAttempt } from "@web-console-next/lib/sign-in-attempt";
import { certificatesIn, connectionLine, domainLine, ssoErrorLine } from "@web-console-next/lib/sso";
import { SSO_CALLBACK_ERRORS } from "@saas/contracts/sso";

const now = new Date("2026-12-24T12:00:00Z");

describe("a connection's line (KT-6)", () => {
  it("says the protocol, whether it is on, and when somebody last got in", () => {
    expect(connectionLine({ protocol: "oidc", status: "draft", lastSignInAt: null }, now)).toBe("OpenID Connect · Not on yet");
    expect(connectionLine({ protocol: "saml", status: "active", lastSignInAt: null }, now)).toBe("SAML · On · Nobody has signed in with it yet");
    expect(connectionLine({ protocol: "saml", status: "disabled", lastSignInAt: "2026-12-24T10:00:00Z" }, now)).toBe("SAML · Off · Last sign-in 2h ago");
  });
});

it("says when a verified domain's record is gone", () => {
  expect(domainLine({ verifiedAt: null, recordMissingSince: null })).toBe("Not verified");
  expect(domainLine({ verifiedAt: "2026-12-01T00:00:00Z", recordMissingSince: null })).toBe("Verified");
  expect(domainLine({ verifiedAt: "2026-12-01T00:00:00Z", recordMissingSince: "2026-12-23T00:00:00Z" })).toBe("TXT record missing");
});

describe("coming back from a provider", () => {
  it("is only for the tab that left: a session in an address somebody made is not taken", () => {
    const attempt = newAttempt();
    const { search, pathname } = new URL(callbackAddress("https://app.keeper.test", attempt));
    expect(pathname).toBe("/auth/callback");
    expect(isThisAttempt(search, attempt)).toBe(true);
    for (const kept of [null, "", newAttempt()]) expect(isThisAttempt(search, kept)).toBe(false);
    for (const made of ["", "?attempt=", "?attempt=null", `?attempt=${newAttempt()}`]) expect([isThisAttempt(made, attempt), isThisAttempt(made, null), isThisAttempt(made, "")]).toEqual([false, false, false]);
  });
});

describe("certificatesIn", () => {
  const pem = (body: string) => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
  it("finds every certificate pasted, with whatever is around them", () => {
    expect(certificatesIn(`subject=/CN=a\n${pem("AAA")}\n\nissuer=b\n${pem("BBB")}\n`)).toEqual([pem("AAA"), pem("BBB")]);
  });
  it("takes one bare body, and nothing from nothing", () => {
    expect(certificatesIn("  MIIC\nabc ")).toEqual(["MIIC\nabc"]);
    expect(certificatesIn(" \n")).toEqual([]);
  });
});

describe("ssoErrorLine", () => {
  it("has a sentence for each refusal, and names the field that is wrong", () => {
    expect(ssoErrorLine({ code: "domain_taken", message: "x" }, "f")).toBe("Another workspace has verified that domain.");
    expect(ssoErrorLine({ code: "validation_failed", details: { fields: { clientSecret: ["Required"] } } }, "f")).toBe("Client secret: Required");
    expect(ssoErrorLine({ code: "validation_failed", details: { fields: { domain: ["Enter a domain, such as example.com"] } } }, "f")).toBe("Enter a domain, such as example.com");
    // One code, two things it is said about: the API's sentence knows which.
    expect(ssoErrorLine({ code: "needs_working_connection", message: "Stop requiring it first" }, "f")).toBe("Stop requiring it first");
    expect(ssoErrorLine({ code: "conflict", message: "This workspace already has that domain" }, "f")).toBe("This workspace already has that domain");
  });
  it("falls back for anything else", () => {
    for (const error of [undefined, null, new Error("boom"), { code: "internal_error", message: "D1_ERROR" }]) expect(ssoErrorLine(error, "Couldn't save")).toBe("Couldn't save");
  });
});

describe("a sign-in through an identity provider that failed", () => {
  it("has words for every code the API sends back", () => {
    const lines = SSO_CALLBACK_ERRORS.map(oauthErrorMessage);
    expect(lines).not.toContain("Something went wrong. Try again.");
    expect(new Set(lines).size).toBe(lines.length);
  });
  it("offers an email code, except where the workspace requires its provider", () => {
    expect(SSO_CALLBACK_ERRORS.filter((c) => !offersEmailCode(c))).toEqual(["sso_required"]);
    expect([offersEmailCode("access_denied"), offersEmailCode(null)]).toEqual([false, false]);
    expect(signInErrorMessage({ code: "sso_required", message: "x" }, "email")).toMatch(/identity provider/);
  });
});
