/// <reference types="@cloudflare/workers-types" />
// keeper-teams KT-6 (design §5.2, §5.3): signing in through an identity
// provider, what SAML refuses, requiring it, and joining by email domain.

import { createRequire } from "node:module";
import { inflateRawSync } from "node:zlib";
import {
  API, APP, backWithCode, BUILDER, certificates, CLIENT_SECRET, createWorld, fragment, goToProvider, GOOGLE, ISSUER, ORG, OTHER_ORG, OTHER_OWNER, orgPublic, OWNER, RETURN_TO,
  type AtProvider, type Certificate, type World,
} from "./helpers/sso-world";

const { SignedXml } = createRequire(import.meta.url)("xml-crypto") as typeof import("xml-crypto");

let world: World;
const log = console.error;
beforeEach(async () => {
  world = await createWorld();
  console.error = () => undefined;
});
afterEach(() => {
  console.error = log;
  world.close();
});

const start = (email: string, extra: object = {}) => world.send("POST", "/v1/auth/sso/start", { body: { email, returnTo: RETURN_TO, ...extra } });
const users = () => world.rows(`SELECT email_lower FROM identity_users ORDER BY email_lower`).map((r) => r.email_lower);
const sessions = () => world.rows(`SELECT id FROM identity_sessions`).length;
const error = (r: Parameters<typeof fragment>[0]) => fragment(r).get("error");
const me = async (token: string) => (await world.send("GET", "/v1/auth/session", { token })).body.data.user;

/** The email code flow, as the app runs it. */
async function byCode(email: string, between: () => Promise<unknown> = async () => undefined) {
  const started = await world.send("POST", "/v1/auth/login/start", { body: { email } });
  if (started.status !== 200) return started;
  await between();
  return world.send("POST", "/v1/auth/login/complete", { body: { challengeId: started.body.data.challengeId, code: started.body.data.delivery.code } });
}

describe("OpenID Connect", () => {
  let id: string;
  beforeEach(async () => {
    await world.verified("acme.com");
    id = await world.connected("oidc", { defaultRole: "builder" });
  });

  it("signs a new person in: an account, the workspace at the default role, a session", async () => {
    const at = await goToProvider(world, "Rae@Acme.com");
    expect(at.url.origin + at.url.pathname).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(at.url.searchParams)).toMatchObject({
      response_type: "code", client_id: "keeper-client", redirect_uri: `${API}/v1/auth/sso/oidc/${id}/callback`, scope: "openid email profile", code_challenge_method: "S256", login_hint: "Rae@Acme.com",
    });
    const back = await backWithCode(world, at, id);
    const token = fragment(back).get("token")!;
    const user = await me(token);
    expect(user).toMatchObject({ email: "rae@acme.com", displayName: "Rae Park" });
    expect(world.members.get(ORG)!.get(user.id)).toBe("builder");
    expect(world.joins).toEqual([{ orgId: ORG, subjectId: user.id, email: "rae@acme.com", role: "builder", via: "sso", leaveInvitation: false }]);
    expect(world.createdWorkspaces).toEqual([]);
    // The secret went in the header, encoded as OAuth asks, and nowhere else.
    const basic = Buffer.from(world.idp.tokenRequest!.headers.get("authorization")!.slice(6), "base64").toString();
    expect(new URLSearchParams(`s=${basic.split(":")[1]}`).get("s")).toBe(CLIENT_SECRET);
    expect(world.idp.tokenRequest!.form.get("client_secret")).toBeNull();
    expect(back.headers.get("set-cookie")).toMatch(/^sp_sso_[\w-]{12}=; .*Max-Age=0/);
    // The next time it is the same account.
    expect((await me(fragment(await backWithCode(world, await goToProvider(world), id)).get("token")!)).id).toBe(user.id);
    expect(users()).toEqual(["rae@acme.com"]);
  });

  it("finds the account somebody already has, by its email", async () => {
    const before = (await byCode("rae@acme.com")).body.data.user.id;
    const after = await me(fragment(await backWithCode(world, await goToProvider(world), id)).get("token")!);
    expect(after.id).toBe(before);
  });

  it("belongs to the browser that began it, once", async () => {
    const cookies: Array<string | undefined> = [undefined, "sp_sso=another", "sp_oauth_state=x"];
    for (const cookie of cookies) expect((await backWithCode(world, await goToProvider(world), id, { cookie })).status).toBe(400);
    const at = await goToProvider(world);
    expect(at.cookie).toMatch(/^sp_sso_[\w-]{12}=.{40,}/);
    const other = await goToProvider(world);
    expect((await backWithCode(world, other, id, { cookie: `${other.cookie.split("=")[0]}=another` })).status).toBe(400);
    expect(fragment(await backWithCode(world, at, id)).get("token")).toBeTruthy();
    expect((await backWithCode(world, at, id)).status).toBe(400);
    expect((await backWithCode(world, await goToProvider(world), id, { query: { state: "made-up" } })).status).toBe(400);
    // The address `start` gives is good once too.
    const { redirectUrl } = (await start("rae@acme.com")).body.data;
    expect([(await world.send("GET", redirectUrl)).status, (await world.send("GET", redirectUrl)).status]).toEqual([303, 400]);
    expect(sessions()).toBe(1);
  });

  it("refuses a token that is not the provider's, for us, now, for this sign-in", async () => {
    const now = Math.floor(Date.now() / 1000);
    const cases: Array<[string, Record<string, unknown>]> = [
      ["another issuer", { iss: "https://evil.test" }],
      ["another audience", { aud: "somebody-else" }],
      ["several audiences, given to nobody", { aud: ["keeper-client", "other"] }],
      ["given to another client", { azp: "other" }],
      ["expired", { exp: now - 600 }],
      ["another sign-in's nonce", { nonce: "other" }],
      ["no subject", { sub: undefined }],
    ];
    for (const [name, claims] of cases) {
      world.idp.claims = claims;
      expect([name, error(await backWithCode(world, await goToProvider(world), id))]).toEqual([name, "sso_failed"]);
    }
    world.idp.claims = {};
    world.idp.forge = true;
    expect(error(await backWithCode(world, await goToProvider(world), id))).toBe("sso_failed");
    world.idp.forge = false;
    // The provider's answer names another provider (RFC 9207).
    expect(error(await backWithCode(world, await goToProvider(world), id, { query: { iss: "https://evil.test" } }))).toBe("sso_failed");
    expect(error(await backWithCode(world, await goToProvider(world), id, { query: { error: "access_denied" } }))).toBe("sso_failed");
    expect([users(), sessions()]).toEqual([[], 0]);
  });

  it("takes an email only when the provider says it is the person's", async () => {
    const attempt = async (claims: object) => {
      world.idp.claims = { ...claims };
      return fragment(await backWithCode(world, await goToProvider(world), id));
    };
    // Entra ID leaves it out; where people edit their own address, that is anybody's.
    for (const email_verified of [undefined, false, "false", "yes", 1]) expect((await attempt({ email_verified })).get("error")).toBe("sso_email_unverified");
    expect((await attempt({ email_verified: "true" })).get("token")).toBeTruthy();
    // An owner may say that people cannot, there.
    const on = await world.admin("PATCH", `/sso/connections/${id}`, { body: { oidc: { acceptUnverifiedEmail: true } } });
    expect(on.body.data.connection.oidc.acceptUnverifiedEmail).toBe(true);
    expect((await attempt({ email_verified: undefined })).get("token")).toBeTruthy();
    expect((await attempt({ email_verified: false })).get("error")).toBe("sso_email_unverified");
  });

  it("asks Google whose Workspace the account is in: anyone can put a company address on a personal one", async () => {
    await world.admin("PATCH", `/sso/connections/${id}`, { body: { oidc: { issuer: GOOGLE, clientSecret: "g" } } });
    const attempt = async (claims: object) => {
      world.idp.claims = { iss: GOOGLE, ...claims };
      return fragment(await backWithCode(world, await goToProvider(world), id));
    };
    expect((await attempt({})).get("error")).toBe("sso_email_domain");
    expect((await attempt({ hd: "evil.com" })).get("error")).toBe("sso_email_domain");
    expect((await attempt({ hd: "acme.com" })).get("token")).toBeTruthy();
  });

  it("leaves an invitation to be accepted, and otherwise joins with the email it may be for", async () => {
    world.invited.add("rae@acme.com");
    const at = await goToProvider(world, "rae@acme.com", { intent: "invite" });
    const user = await me(fragment(await backWithCode(world, at, id)).get("token")!);
    expect(world.joins.at(-1)).toMatchObject({ email: "rae@acme.com", leaveInvitation: true });
    expect([world.members.get(ORG)!.has(user.id), world.createdWorkspaces]).toEqual([false, []]);
    // They never pressed Join: the next sign-in uses the invitation.
    await backWithCode(world, await goToProvider(world), id);
    expect(world.joins.at(-1)).toMatchObject({ leaveInvitation: false });
    expect(world.members.get(ORG)!.has(user.id)).toBe(true);
  });

  it("gives no session when the workspace could not be joined", async () => {
    const at = await goToProvider(world);
    world.membershipDown = true;
    expect(error(await backWithCode(world, at, id))).toBe("sso_unavailable");
    expect(world.rows(`SELECT id FROM identity_sessions WHERE revoked_at IS NULL`)).toEqual([]);
    expect(world.rows(`SELECT last_sign_in_at FROM identity_sso_connections`)).toEqual([{ last_sign_in_at: null }]);
  });

  it("lets two tabs sign in at once", async () => {
    const [one, two] = [await goToProvider(world), await goToProvider(world)];
    const cookie = `${one.cookie}; ${two.cookie}`;
    expect(fragment(await backWithCode(world, one, id, { cookie })).get("token")).toBeTruthy();
    expect(fragment(await backWithCode(world, two, id, { cookie })).get("token")).toBeTruthy();
  });

  it("notes a sign-in it refused, with no token in the note", async () => {
    world.idp.forge = true;
    expect(error(await backWithCode(world, await goToProvider(world), id))).toBe("sso_failed");
    const [event] = world.rows(`SELECT event_type, outcome, metadata FROM identity_security_events ORDER BY rowid DESC LIMIT 1`);
    expect(event).toMatchObject({ event_type: "sso.sign_in.failed", outcome: "failure" });
    expect(JSON.parse(String(event!.metadata))).toEqual({ connectionId: id, reason: "sso_failed" });
  });

  it("speaks only for its workspace's own domains", async () => {
    await byCode("ceo@other.com");
    await world.verified("other.com", OTHER_ORG, OTHER_OWNER);
    const before = sessions();
    for (const email of ["ceo@other.com", "someone@gmail.com", "x@sub.acme.com", "rae@acme.com.evil.test"]) {
      world.idp.claims = { email };
      expect([email, error(await backWithCode(world, await goToProvider(world), id))]).toEqual([email, "sso_email_domain"]);
    }
    world.idp.claims = { email: undefined };
    expect(error(await backWithCode(world, await goToProvider(world), id))).toBe("sso_email_missing");
    world.idp.claims = { email_verified: false };
    expect(error(await backWithCode(world, await goToProvider(world), id))).toBe("sso_email_unverified");
    expect(sessions()).toBe(before);
  });

  it("does not open an account it was linked to once the domain is somebody else's", async () => {
    await backWithCode(world, await goToProvider(world), id);
    // acme.com moves to the other workspace; this one has acme.dev.
    const domains = (await world.admin("GET", "/domains")).body.data.domains;
    await world.admin("DELETE", `/domains/${domains[0].id}`);
    await world.verified("acme.com", OTHER_ORG, OTHER_OWNER);
    await world.verified("acme.dev");
    world.idp.claims = { email: "rae@acme.dev" };
    const before = sessions();
    expect(error(await backWithCode(world, await goToProvider(world, "rae@acme.dev"), id))).toBe("sso_email_domain");
    expect(sessions()).toBe(before);
  });

  it("does not count as proof of settings that changed on the way", async () => {
    const at = await goToProvider(world);
    const real = world.env.MEMBERSHIP_WORKER;
    // The owner saves another secret after the callback has read the connection.
    const taken = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      if (String(input).endsWith("/token")) await world.admin("PATCH", `/sso/connections/${id}`, { body: { oidc: { clientSecret: "newer" } } });
      return taken(input, init);
    }) as typeof fetch;
    expect(fragment(await backWithCode(world, at, id)).get("token")).toBeTruthy();
    globalThis.fetch = taken;
    expect(world.env.MEMBERSHIP_WORKER).toBe(real);
    expect((await world.admin("GET", `/sso/connections/${id}`)).body.data.connection.lastSignInAt).toBeNull();
  });

  it("stops when the connection is turned off, on the way too", async () => {
    const at = await goToProvider(world);
    const { redirectUrl } = (await start("rae@acme.com")).body.data;
    await world.admin("PATCH", `/sso/connections/${id}`, { body: { status: "disabled" } });
    expect(error(await world.send("GET", redirectUrl))).toBe("sso_unavailable");
    expect(error(await backWithCode(world, at, id))).toBe("sso_unavailable");
    expect((await start("rae@acme.com")).body.data).toEqual({ sso: false });
  });

  it("starts only for a known domain, and sends nobody outside the app", async () => {
    for (const email of ["rae@gmail.com", "rae@sub.acme.com"]) expect((await start(email)).body.data).toEqual({ sso: false });
    expect((await start("rae@acme.com")).body.data).toEqual({ sso: true, name: "Okta", redirectUrl: expect.stringMatching(new RegExp(`^${API}/v1/auth/sso/${id}/begin\\?ticket=`)) });
    for (const returnTo of ["https://evil.test/auth/callback", `${APP}.evil.test`, "javascript:alert(1)", undefined]) expect((await start("rae@acme.com", { returnTo })).status).toBe(422);
    expect((await start("not an email")).status).toBe(422);
    expect((await start("rae@acme.com", { intent: "other" })).status).toBe(422);
    // The email is not in the address the browser is given.
    expect((await start("rae@acme.com")).body.data.redirectUrl).not.toContain("rae");
  });

  it("does not bring back somebody who was removed, and gives them a workspace of their own", async () => {
    const user = await me(fragment(await backWithCode(world, await goToProvider(world), id)).get("token")!);
    world.members.get(ORG)!.set(user.id, "removed");
    expect(fragment(await backWithCode(world, await goToProvider(world), id)).get("token")).toBeTruthy();
    expect(world.members.get(ORG)!.get(user.id)).toBe("removed");
    expect(world.createdWorkspaces.map((w) => w.owner)).toEqual([user.id]);
  });
});

// ── SAML ─────────────────────────────────────────────────────────────────────

interface Said {
  to?: string | null;
  name?: string;
  audience?: string;
  recipient?: string;
  destination?: string;
  method?: string;
  issuer?: string;
  expiresIn?: number;
  assertionId?: string;
}

const ACS = (id: string) => `${API}/v1/auth/sso/saml/${id}/acs`;

function response(id: string, said: Said): string {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const answers = said.to === null || said.to === undefined ? "" : ` InResponseTo="${said.to}"`;
  const until = at(said.expiresIn ?? 300_000);
  const issuer = `<saml:Issuer>${said.issuer ?? ISSUER}</saml:Issuer>`;
  return (
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${Math.random().toString(36).slice(2)}" Version="2.0" IssueInstant="${at(0)}" Destination="${said.destination ?? ACS(id)}"${answers}>${issuer}` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    `<saml:Assertion ID="_a${said.assertionId ?? Math.random().toString(36).slice(2)}" Version="2.0" IssueInstant="${at(0)}">${issuer}` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${said.name ?? "rae@acme.com"}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="${said.method ?? "urn:oasis:names:tc:SAML:2.0:cm:bearer"}"><saml:SubjectConfirmationData${answers} NotOnOrAfter="${until}" Recipient="${said.recipient ?? ACS(id)}"/></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${at(-60_000)}" NotOnOrAfter="${until}"><saml:AudienceRestriction><saml:Audience>${said.audience ?? `${API}/v1/auth/sso/saml/${id}/metadata`}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${at(0)}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement></saml:Assertion></samlp:Response>`
  );
}

function sign(xml: string, what: "Response" | "Assertion", by: Certificate = certificates().idp, hash: "sha256" | "sha1" = "sha256"): string {
  const old = hash === "sha1";
  const signer = new SignedXml({
    privateKey: by.key,
    signatureAlgorithm: old ? "http://www.w3.org/2000/09/xmldsig#rsa-sha1" : "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  const xpath = `/*[local-name(.)='Response']${what === "Assertion" ? "/*[local-name(.)='Assertion']" : ""}`;
  signer.addReference({
    xpath,
    digestAlgorithm: old ? "http://www.w3.org/2000/09/xmldsig#sha1" : "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"],
  });
  signer.computeSignature(xml, { location: { reference: `${xpath}/*[local-name(.)='Issuer']`, action: "after" } });
  return signer.getSignedXml();
}
const signed = (xml: string, by?: Certificate) => sign(sign(xml, "Assertion", by), "Response", by);

describe("SAML", () => {
  let id: string;
  beforeEach(async () => {
    await world.verified("acme.com");
    id = await world.connected("saml");
  });

  const requestId = (at: AtProvider) => /ID="([^"]+)"/.exec(inflateRawSync(Buffer.from(at.url.searchParams.get("SAMLRequest")!, "base64")).toString())![1]!;
  const post = (at: AtProvider, xml: string, over: { relay?: string; cookie?: string } = {}) =>
    world.send("POST", ACS(id), {
      form: { SAMLResponse: Buffer.from(xml).toString("base64"), RelayState: over.relay ?? at.url.searchParams.get("RelayState")! },
      cookie: over.cookie ?? at.cookie,
    });

  it("signs a person in from an answer signed twice, to a request of ours", async () => {
    const at = await goToProvider(world);
    expect(at.url.origin + at.url.pathname).toBe(`${ISSUER}/sso`);
    const asked = inflateRawSync(Buffer.from(at.url.searchParams.get("SAMLRequest")!, "base64")).toString();
    expect(asked).toContain(`AssertionConsumerServiceURL="${ACS(id)}"`);
    const back = await post(at, signed(response(id, { to: requestId(at), name: "Rae@acme.com" })));
    const user = await me(fragment(back).get("token")!);
    expect(user.email).toBe("Rae@acme.com");
    expect(world.members.get(ORG)!.get(user.id)).toBe("viewer");
    expect(users()).toEqual(["rae@acme.com"]);
  });

  it("sets a cookie the provider's form post brings back", async () => {
    const begun = await world.send("GET", (await start("rae@acme.com")).body.data.redirectUrl);
    expect(begun.headers.get("set-cookie")).toMatch(/^sp_sso_[\w-]{12}=[^;]+; HttpOnly; Path=\/v1\/auth\/sso; Max-Age=600; SameSite=None; Secure$/);
  });

  it("refuses every answer that is not whole, ours and new", async () => {
    const { evil } = certificates();
    type Make = (to: string) => string;
    const good: Make = (to) => signed(response(id, { to }));
    const inner = (xml: string) => /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(xml)![0];
    const cases: Array<[string, Make]> = [
      ["unsigned", (to) => response(id, { to })],
      ["only the assertion signed", (to) => sign(response(id, { to }), "Assertion")],
      ["only the response signed", (to) => sign(response(id, { to }), "Response")],
      ["signed by somebody else", (to) => signed(response(id, { to }), evil)],
      ["signed with SHA-1", (to) => sign(sign(response(id, { to }), "Assertion", undefined, "sha1"), "Response", undefined, "sha1")],
      ["changed after it was signed", (to) => good(to).replace("rae@acme.com", "ceo@acme.com")],
      ["a comment in the name", (to) => good(to).replace("rae@acme.com", "rae@acme.com<!---->.evil.test")],
      ["for another audience", (to) => signed(response(id, { to, audience: "https://other.test" }))],
      ["for another recipient", (to) => signed(response(id, { to, recipient: "https://other.test/acs" }))],
      ["sent to another address", (to) => signed(response(id, { to, destination: "https://other.test/acs" }))],
      ["confirmed another way", (to) => signed(response(id, { to, method: "urn:oasis:names:tc:SAML:2.0:cm:sender-vouches" }))],
      ["from another provider", (to) => signed(response(id, { to, issuer: "https://other.test" }))],
      ["expired", (to) => signed(response(id, { to, expiresIn: -600_000 }))],
      ["to no request", () => signed(response(id, { to: null }))],
      ["to a request we did not make", () => signed(response(id, { to: "_somebody-elses" }))],
      ["with a DOCTYPE", (to) => `<!DOCTYPE x [<!ENTITY a "b">]>${good(to)}`],
      ["with a second assertion in front", (to) => { const xml = good(to); return xml.replace(inner(xml), inner(response(id, { to, name: "ceo@acme.com" })) + inner(xml)); }],
      ["wrapped in another response", (to) => response(id, { to, name: "ceo@acme.com" }).replace("<samlp:Status>", `<samlp:Extensions>${good(to)}</samlp:Extensions><samlp:Status>`)],
      ["not XML", () => "nonsense"],
      ["empty", () => ""],
    ];
    for (const [name, make] of cases) {
      const at = await goToProvider(world);
      expect([name, error(await post(at, make(requestId(at))))]).toEqual([name, "sso_failed"]);
    }
    expect([users(), sessions()]).toEqual([[], 0]);
  });

  it("refuses what was begun at the provider, in another browser, or used before", async () => {
    const at = await goToProvider(world);
    const xml = signed(response(id, { to: requestId(at) }));
    // Begun at the provider: no RelayState of ours.
    for (const relay of ["", "https://app.keeper.test", "made-up"]) expect((await post(at, xml, { relay })).status).toBe(400);
    expect(fragment(await post(at, xml)).get("token")).toBeTruthy();
    expect((await post(at, xml)).status).toBe(400);
    const other = await goToProvider(world);
    expect((await post(other, signed(response(id, { to: requestId(other) })), { cookie: "sp_sso=another" })).status).toBe(400);
    // One assertion, put into an answer to a second request.
    const first = await goToProvider(world);
    await post(first, signed(response(id, { to: requestId(first), assertionId: "same" })));
    const second = await goToProvider(world);
    expect(error(await post(second, signed(response(id, { to: requestId(second), assertionId: "same" }))))).toBe("sso_failed");
    expect(sessions()).toBe(2);
  });

  it("speaks only for its workspace's domains, and needs an email", async () => {
    for (const [name, expected] of [["ceo@other.com", "sso_email_domain"], ["raepark", "sso_email_missing"]] as const) {
      const at = await goToProvider(world);
      expect(error(await post(at, signed(response(id, { to: requestId(at), name }))))).toBe(expected);
    }
    expect(sessions()).toBe(0);
  });

  it("takes either certificate while a provider changes its key", async () => {
    await world.admin("PATCH", `/sso/connections/${id}`, { body: { saml: { certificates: [certificates().idp.pem, certificates().evil.pem] } } });
    const at = await goToProvider(world);
    expect(fragment(await post(at, signed(response(id, { to: requestId(at) }), certificates().evil))).get("token")).toBeTruthy();
  });

  it("describes itself to a provider, and answers nothing for another protocol", async () => {
    const metadata = await world.send("GET", `/v1/auth/sso/saml/${id}/metadata`);
    expect(metadata.headers.get("content-type")).toContain("application/samlmetadata+xml");
    expect(metadata.body).toContain(`entityID="${API}/v1/auth/sso/saml/${id}/metadata"`);
    expect(metadata.body).toContain(`Location="${ACS(id)}"`);
    expect((await world.send("GET", `/v1/auth/sso/oidc/${id}/callback?state=x&code=y`)).status).toBe(404);
    expect((await world.send("GET", `/v1/auth/sso/saml/sso_${"0".repeat(32)}/metadata`)).status).toBe(404);
    expect((await world.send("GET", ACS(id))).status).toBe(405);
  });
});

describe("requiring it", () => {
  let id: string;
  let domain: string;
  beforeEach(async () => {
    domain = await world.verified("acme.com");
    id = await world.connected("oidc");
    await backWithCode(world, await goToProvider(world), id);
  });
  const require = (on = true) => world.admin("PATCH", `/domains/${domain}`, { body: { requireSso: on } });

  it("gives no code to an email at that domain, and makes no account for it", async () => {
    await require();
    const refused = await world.send("POST", "/v1/auth/login/start", { body: { email: " New@ACME.com " } });
    expect([refused.status, refused.body.error.code]).toEqual([403, "sso_required"]);
    expect(users()).toEqual(["rae@acme.com"]);
    expect((await byCode("ada@elsewhere.org")).status).toBe(200);
    expect(fragment(await backWithCode(world, await goToProvider(world), id)).get("token")).toBeTruthy();
    await require(false);
    expect((await byCode("rae@acme.com")).status).toBe(200);
  });

  it("does not take a code that was sent before", async () => {
    const before = sessions();
    const late = await byCode("rae@acme.com", () => require());
    expect([late.status, late.body.error.code]).toEqual([403, "sso_required"]);
    expect(sessions()).toBe(before);
  });

  it("keeps the sessions there are", async () => {
    const token = (await byCode("rae@acme.com")).body.data.token;
    await require();
    expect((await world.send("GET", "/v1/auth/session", { token })).status).toBe(200);
  });
});

describe("joining by email domain", () => {
  let domain: string;
  beforeEach(async () => {
    domain = await world.verified("acme.com");
  });
  const autoJoin = (body: object = { autoJoin: true, autoJoinRole: "builder" }) => world.admin("PATCH", `/domains/${domain}`, { body });
  const joinable = (token: string) => world.send("GET", "/v1/auth/joinable-workspaces", { token });
  const join = (token: string, org = ORG) => world.send("POST", "/v1/auth/joinable-workspaces", { token, body: { orgId: orgPublic(org) } });

  it("puts a new person in the workspace instead of making them one", async () => {
    await autoJoin();
    const { user } = (await byCode("new@acme.com")).body.data;
    expect(world.joins).toEqual([{ orgId: ORG, subjectId: user.id, email: "new@acme.com", role: "builder", via: "domain" }]);
    expect(world.createdWorkspaces).toEqual([]);
    // Anyone else still gets their own.
    await byCode("ada@elsewhere.org");
    expect(world.createdWorkspaces).toHaveLength(1);
  });

  it("does nothing until it is turned on, for an unverified email, or for somebody taken out", async () => {
    await byCode("a@acme.com");
    expect([world.joins, world.createdWorkspaces.length]).toEqual([[], 1]);
    await autoJoin();
    await world.send("POST", "/v1/auth/login/start", { body: { email: "b@acme.com" } });
    expect(world.joins).toEqual([]);
    const { user } = (await byCode("c@acme.com")).body.data;
    world.members.get(ORG)!.set(user.id, "removed");
    const { token } = (await byCode("c@acme.com")).body.data;
    expect(world.members.get(ORG)!.get(user.id)).toBe("removed");
    expect((await joinable(token)).body.data).toEqual({ workspaces: [] });
    expect((await join(token)).status).toBe(404);
  });

  it("offers it to somebody who has an account", async () => {
    const { token, user } = (await byCode("rae@acme.com")).body.data;
    expect((await joinable(token)).body.data).toEqual({ workspaces: [] });
    await autoJoin();
    expect((await joinable(token)).body.data).toEqual({ workspaces: [{ id: orgPublic(ORG), name: "Acme", slug: "acme" }] });
    expect((await join(token, OTHER_ORG)).status).toBe(404);
    world.full.add(ORG);
    expect((await join(token)).status).toBe(412);
    world.full.clear();
    expect((await join(token)).body.data).toEqual({ workspace: { id: orgPublic(ORG), name: "Acme", slug: "acme" } });
    expect(world.members.get(ORG)!.get(user.id)).toBe("builder");
    expect((await joinable(token)).body.data).toEqual({ workspaces: [] });
    for (const bad of ["", "sk_0123", "sps_ses_x.y"]) expect((await joinable(bad)).status).toBe(401);
  });

  it("is not for a connected app, such as the web clipper (KU-8)", async () => {
    await autoJoin();
    const { token, user } = (await byCode("rae@acme.com")).body.data;
    world.members.get(ORG)!.delete(user.id);
    const app = (await world.send("POST", "/v1/auth/sessions/delegate", { token, body: { label: "Web clipper" } })).body.data.token;
    expect((await joinable(app)).status).toBe(403);
    expect((await join(app)).status).toBe(403);
    expect(world.members.get(ORG)!.has(user.id)).toBe(false);
    expect((await joinable(token)).status).toBe(200);
  });

  it("does not offer it where SSO is required: signing in through it is the way in", async () => {
    await autoJoin();
    const { token } = (await byCode("rae@acme.com")).body.data;
    world.members.get(ORG)!.clear();
    world.members.get(ORG)!.set(OWNER, "owner").set(BUILDER, "builder");
    expect((await joinable(token)).body.data.workspaces).toHaveLength(1);
    const id = await world.connected("oidc");
    world.idp.claims = { email: "first@acme.com", sub: "first" };
    await backWithCode(world, await goToProvider(world), id);
    await world.admin("PATCH", `/domains/${domain}`, { body: { requireSso: true } });
    expect((await joinable(token)).body.data).toEqual({ workspaces: [] });
    expect((await join(token)).status).toBe(404);
  });
});

describe("a connected app where SSO is required (KU-8)", () => {
  it("lasts no longer than the sign-in it came from", async () => {
    const days = (s: { createdAt: string; expiresAt: string }) => Math.round((Date.parse(s.expiresAt) - Date.parse(s.createdAt)) / 86_400_000);
    const delegate = async (token: string) => (await world.send("POST", "/v1/auth/sessions/delegate", { token, body: { label: "Web clipper" } })).body.data.session;
    const domain = await world.verified("acme.com");
    const { token } = (await byCode("rae@acme.com")).body.data;
    expect(days(await delegate(token))).toBe(90);
    const id = await world.connected("oidc");
    const theirs = fragment(await backWithCode(world, await goToProvider(world), id)).get("token")!;
    expect((await world.admin("PATCH", `/domains/${domain}`, { body: { requireSso: true } })).status).toBe(200);
    for (const signIn of [theirs, token]) expect(days(await delegate(signIn))).toBe(30);
    // Another company's rule is not theirs.
    expect(days(await delegate((await byCode("ada@elsewhere.org")).body.data.token))).toBe(90);
  });
});
