/// <reference types="@cloudflare/workers-types" />
// keeper-teams KT-6 (design §5.1, §5.3): a workspace's domains and connections,
// and who may change them.

import {
  ADMIN, backWithCode, BUILDER, certificates, CLIENT_SECRET, createWorld, goToProvider, ISSUER, ORG, OTHER_ORG, OTHER_OWNER, OWNER, type World,
} from "./helpers/sso-world";
import { domainOf, normalizeDomain } from "../../../apps/identity-worker/src/sso/domains";
import { publicHttpsUrl } from "../../../apps/identity-worker/src/sso/oidc";

let world: World;
beforeEach(async () => {
  world = await createWorld();
});
afterEach(() => world.close());

const code = (r: { body: { error?: { code: string } } }) => r.body.error?.code;
const audit = () => world.rows(`SELECT event_type, category, actor_id, description FROM events_audit_entries ORDER BY rowid`);
const patchDomain = (id: string, body: unknown, actor = OWNER) => world.admin("PATCH", `/domains/${id}`, { body, actor });
const patch = (id: string, body: unknown, actor = OWNER) => world.admin("PATCH", `/sso/connections/${id}`, { body, actor });

/** Somebody signs in, so the connection is known to work. */
async function signInOnce(id: string) {
  expect((await backWithCode(world, await goToProvider(world), id)).headers.get("location")).toContain("#token=");
}

describe("domains", () => {
  it("is verified by the TXT record it was given, and not before", async () => {
    const added = await world.admin("POST", "/domains", { body: { domain: " @Acme.COM. " }, actor: ADMIN });
    expect(added.status).toBe(201);
    const { id, record, ...rest } = added.body.data.domain;
    expect(rest).toEqual({ domain: "acme.com", verifiedAt: null, autoJoin: false, autoJoinRole: "viewer", requireSso: false, recordMissingSince: null });
    expect(record).toEqual({ name: "_keeper.acme.com", value: expect.stringMatching(/^keeper-verify=[0-9a-f]{40}$/) });

    const verify = () => world.admin("POST", `/domains/${id}/verify`, { actor: ADMIN });
    expect([(await verify()).status, code(await verify())]).toEqual([409, "domain_record_not_found"]);
    world.dns.set("_keeper.acme.com", ['"v=spf1 -all"', '"keeper-verify=somebody-elses"', `"x${record.value}"`]);
    expect(code(await verify())).toBe("domain_record_not_found");
    // DNS may send a long record in pieces.
    world.dns.set("_keeper.acme.com", ['"v=spf1 -all"', `"${record.value.slice(0, 20)}" "${record.value.slice(20)}"`]);
    expect((await verify()).body.data.domain.verifiedAt).toEqual(expect.any(String));
    expect(world.called.filter((u) => u.includes("dns")).every((u) => u.startsWith("https://cloudflare-dns.com/dns-query?name=_keeper.acme.com&type=TXT"))).toBe(true);
    expect(audit().map((r) => [r.event_type, r.category, r.actor_id])).toEqual([
      ["email_domain.added", "security", ADMIN],
      ["email_domain.verified", "security", ADMIN],
    ]);
    // Once is enough: saying so again asks nobody and writes nothing.
    world.dns.clear();
    expect((await verify()).status).toBe(200);
    expect(audit()).toHaveLength(2);
  });

  it("belongs to one workspace: the first to prove it", async () => {
    // Both ask; whoever publishes the record first has it.
    const theirs = await world.admin("POST", "/domains", { body: { domain: "acme.com" }, org: OTHER_ORG, actor: OTHER_OWNER });
    await world.verified("acme.com");
    const { id, record } = theirs.body.data.domain;
    world.dns.set(record.name, [...world.dns.get(record.name)!, `"${record.value}"`]);
    const late = await world.admin("POST", `/domains/${id}/verify`, { org: OTHER_ORG, actor: OTHER_OWNER });
    expect([late.status, code(late)]).toEqual([409, "domain_taken"]);
    expect((await world.admin("POST", "/domains", { body: { domain: "acme.com" } })).status).toBe(409);
  });

  it("refuses public mail domains and what is no domain", async () => {
    for (const domain of ["gmail.com", "GoogleMail.com", "outlook.com", "icloud.com", "proton.me", "qq.com"])
      expect([domain, code(await world.admin("POST", "/domains", { body: { domain } }))]).toEqual([domain, "public_email_domain"]);
    for (const domain of ["", "acme", "https://acme.com", "acme.com/x", "a b.com", "127.0.0.1", "0x7f.1", "-acme.com", "acme..com", 7, undefined])
      expect([domain, (await world.admin("POST", "/domains", { body: { domain } })).status]).toEqual([domain, 422]);
    expect(normalizeDomain("Bücher.example")).toBe("xn--bcher-kva.example");
    expect([domainOf("a@b@Acme.com"), domainOf("@acme.com"), domainOf("nobody")]).toEqual(["acme.com", null, null]);
  });

  it("only owners and admins see or change them, never an API key, and another workspace's do not exist", async () => {
    const id = await world.verified("acme.com");
    const tries = (actor: string | null, extra: object = {}) =>
      Promise.all(
        ([["GET", "/domains"], ["POST", "/domains"], ["POST", `/domains/${id}/verify`], ["PATCH", `/domains/${id}`], ["DELETE", `/domains/${id}`], ["GET", "/sso/connections"], ["POST", "/sso/connections"]] as const).map(
          async ([method, path]) => (await world.admin(method, path, { actor, ...(method === "GET" ? {} : { body: { domain: "x.com", autoJoin: true } }), ...extra })).status,
        ),
      );
    expect(await tries(BUILDER)).toEqual(Array(7).fill(404));
    expect(await tries(OTHER_OWNER)).toEqual(Array(7).fill(404));
    expect(await tries(OWNER, { type: "service_principal" })).toEqual(Array(7).fill(404));
    expect(await tries(null)).toEqual(Array(7).fill(401));
    // By its id, from a workspace the caller does run.
    for (const method of ["PATCH", "DELETE"]) expect((await world.admin(method, `/domains/${id}`, { org: OTHER_ORG, actor: OTHER_OWNER, body: { autoJoin: true } })).status).toBe(404);
    expect((await world.admin("GET", "/domains", { actor: ADMIN })).body.data.domains).toHaveLength(1);
  });

  it("lets people join only once it is verified, and says what changed", async () => {
    const pending = (await world.admin("POST", "/domains", { body: { domain: "acme.dev" } })).body.data.domain.id;
    expect((await patchDomain(pending, { autoJoin: true })).status).toBe(409);
    const id = await world.verified("acme.com");
    const changed = await patchDomain(id, { autoJoin: true, autoJoinRole: "builder" }, ADMIN);
    expect(changed.body.data.domain).toMatchObject({ autoJoin: true, autoJoinRole: "builder", requireSso: false });
    expect(audit().at(-1)).toMatchObject({ event_type: "email_domain.updated", description: "For acme.com: let people join without an invitation, gave people who join the role builder" });
    const before = audit().length;
    expect((await patchDomain(id, { autoJoin: true })).status).toBe(200);
    expect(audit()).toHaveLength(before);
    for (const body of [{}, { autoJoin: "yes" }, { autoJoinRole: "admin" }, { autoJoinRole: "owner" }, { verifiedAt: "now" }, []]) expect((await patchDomain(id, body)).status).toBe(422);
  });

  it("requires SSO only through a connection somebody has signed in with, which then stays", async () => {
    const domain = await world.verified("acme.com");
    expect(code(await patchDomain(domain, { requireSso: true }))).toBe("needs_working_connection");
    const id = await world.connected("oidc");
    // Active, and nobody has got in through it: requiring it could lock everyone out.
    expect(code(await patchDomain(domain, { requireSso: true }))).toBe("needs_working_connection");
    await signInOnce(id);
    expect((await patchDomain(domain, { requireSso: true }, ADMIN)).body.data.domain.requireSso).toBe(true);

    expect(code(await patch(id, { status: "disabled" }))).toBe("needs_working_connection");
    expect(code(await world.admin("DELETE", `/sso/connections/${id}`))).toBe("needs_working_connection");
    expect(audit().some((r) => /connection\.(removed|disabled)/.test(String(r.event_type)))).toBe(false);
    await patchDomain(domain, { requireSso: false });
    expect((await patch(id, { status: "disabled" })).status).toBe(200);
    expect((await world.admin("DELETE", `/sso/connections/${id}`)).body.data).toEqual({ deleted: true });
  });
});

// The independent review: verified once was trusted for ever, and the real
// owner of a domain could not take it back.
describe("a domain whose record is gone", () => {
  const theirs = (method: string, path: string, body?: unknown) => world.admin(method, path, { org: OTHER_ORG, actor: OTHER_OWNER, ...(body ? { body } : {}) });
  const row = () => world.rows(`SELECT verified_at, auto_join, require_sso FROM identity_org_domains WHERE org_id = ?`, ORG)[0]!;
  /** As if the last look was long ago, and the record had been missing since then. */
  const later = (missing: boolean) => world.rows(`UPDATE identity_org_domains SET check_at = '2026-01-01T00:00:00.000Z'${missing ? ", missing_since = '2026-01-01T00:00:00.000Z'" : ""}`);
  const start = () => world.send("POST", "/v1/auth/sso/start", { body: { email: "rae@acme.com", returnTo: "https://app.keeper.test/auth/callback" } });

  it("goes to another workspace that proves it, and only then", async () => {
    const mine = await world.verified("acme.com");
    await patchDomain(mine, { autoJoin: true });
    const { id, record } = (await theirs("POST", "/domains", { domain: "acme.com" })).body.data.domain;
    // Without the new record nothing is taken, whatever became of the old one.
    const old = world.dns.get("_keeper.acme.com")!;
    world.dns.clear();
    expect(code(await theirs("POST", `/domains/${id}/verify`))).toBe("domain_record_not_found");
    expect(row().verified_at).not.toBeNull();
    // With both records there, it stays where it is.
    world.dns.set(record.name, [...old, `"${record.value}"`]);
    expect(code(await theirs("POST", `/domains/${id}/verify`))).toBe("domain_taken");
    world.dns.set(record.name, [`"${record.value}"`]);
    expect((await theirs("POST", `/domains/${id}/verify`)).body.data.domain.verifiedAt).toEqual(expect.any(String));
    expect(row()).toEqual({ verified_at: null, auto_join: 0, require_sso: 0 });
    // The workspace that lost it is told, and not by whom.
    const told = world.rows(`SELECT org_id, actor_type, description FROM events_audit_entries WHERE event_type = 'email_domain.lapsed'`);
    expect(told).toEqual([{ org_id: ORG, actor_type: "system", description: "acme.com is no longer verified: its TXT record is gone" }]);
  });

  it("is looked up again as people sign in, and lapses after a few days", async () => {
    const domain = await world.verified("acme.com");
    const id = await world.connected("oidc");
    await signInOnce(id);
    await patchDomain(domain, { requireSso: true });
    const looks = () => world.called.filter((u) => u.includes("dns")).length;
    const before = looks();
    expect((await start()).body.data.sso).toBe(true);
    expect(looks()).toBe(before);

    later(false);
    world.dns.clear();
    expect((await start()).body.data.sso).toBe(true);
    expect((await world.admin("GET", "/domains")).body.data.domains[0].recordMissingSince).toEqual(expect.any(String));
    // Back in time: as if nothing had happened.
    const { record } = (await world.admin("GET", "/domains")).body.data.domains[0];
    later(true);
    world.dns.set(record.name, [`"${record.value}"`]);
    expect((await start()).body.data.sso).toBe(true);
    expect((await world.admin("GET", "/domains")).body.data.domains[0].recordMissingSince).toBeNull();

    later(true);
    world.dns.clear();
    expect((await start()).body.data.sso).toBe(false);
    expect(row()).toEqual({ verified_at: null, auto_join: 0, require_sso: 0 });
    // Nobody is locked out with it: a code works again.
    expect((await world.send("POST", "/v1/auth/login/start", { body: { email: "rae@acme.com" } })).status).toBe(200);
  });

  it("is kept when DNS does not answer", async () => {
    await world.verified("acme.com");
    await world.connected("oidc");
    later(true);
    world.dnsDown = true;
    expect((await start()).body.data.sso).toBe(true);
    expect(row().verified_at).not.toBeNull();
    const looks = world.called.length;
    await start();
    expect(world.called).toHaveLength(looks);
  });
});

describe("connections", () => {
  it("cannot be broken while a domain requires it; a second certificate is no break", async () => {
    const domain = await world.verified("acme.com");
    const id = await world.connected("oidc");
    await signInOnce(id);
    await patchDomain(domain, { requireSso: true });
    for (const oidc of [{ clientId: "typo" }, { clientSecret: "typo" }, { acceptUnverifiedEmail: true }]) expect(code(await patch(id, { oidc }))).toBe("needs_working_connection");
    expect((await patch(id, { name: "Okta, renamed" })).status).toBe(200);
    expect((await world.admin("GET", `/sso/connections/${id}`)).body.data.connection).toMatchObject({ name: "Okta, renamed", lastSignInAt: expect.any(String), oidc: { clientId: "keeper-client" } });

    world.rows(`UPDATE identity_sso_connections SET status = 'disabled'`);
    const saml = await world.connected("saml");
    world.rows(`UPDATE identity_sso_connections SET last_sign_in_at = '2026-12-01T00:00:00.000Z' WHERE id = ?`, saml);
    const { idp, evil } = certificates();
    expect(code(await patch(saml, { saml: { certificates: [evil.pem] } }))).toBe("needs_working_connection");
    expect((await patch(saml, { saml: { certificates: [evil.pem, idp.pem] } })).body.data.connection.lastSignInAt).toEqual(expect.any(String));
  });

  it("keeps the client secret: encrypted where it is stored, and in no answer", async () => {
    const id = await world.connected("oidc", { activate: false });
    const list = await world.admin("GET", "/sso/connections", { actor: ADMIN });
    expect(list.body.data).toEqual({
      oidcAvailable: true,
      canChange: false,
      connections: [
        {
          id, protocol: "oidc", name: "Okta", defaultRole: "viewer", status: "draft", lastSignInAt: null, saml: null,
          oidc: { issuer: ISSUER, clientId: "keeper-client", hasClientSecret: true, acceptUnverifiedEmail: false },
          provider: { redirectUrl: `https://api.keeper.test/v1/auth/sso/oidc/${id}/callback`, entityId: null },
        },
      ],
    });
    const stored = String(world.rows(`SELECT client_secret_enc FROM identity_sso_connections`)[0]!.client_secret_enc);
    expect(stored).toMatch(/^v1\./);
    const everything = JSON.stringify([list.body, await world.admin("GET", `/sso/connections/${id}`), world.rows(`SELECT * FROM events_event_log`), audit(), stored]);
    expect(everything).not.toContain(CLIENT_SECRET);
    expect(everything).not.toContain(Buffer.from(CLIENT_SECRET).toString("base64"));
  });

  it("is the owner's to change: an admin sees it and no more", async () => {
    const id = await world.connected("saml");
    const asAdmin = await Promise.all([
      patch(id, { saml: { certificates: [certificates().evil.pem] } }, ADMIN),
      patch(id, { status: "disabled" }, ADMIN),
      world.admin("DELETE", `/sso/connections/${id}`, { actor: ADMIN }),
      world.admin("POST", "/sso/connections", { actor: ADMIN, body: { protocol: "saml", name: "Mine" } }),
    ]);
    expect(asAdmin.map((r) => r.status)).toEqual([403, 403, 403, 403]);
    expect((await world.admin("GET", `/sso/connections/${id}`, { actor: ADMIN })).body.data.connection.status).toBe("active");
    for (const method of ["GET", "PATCH", "DELETE"]) expect((await world.admin(method, `/sso/connections/${id}`, { org: OTHER_ORG, actor: OTHER_OWNER, ...(method === "PATCH" ? { body: { name: "x" } } : {}) })).status).toBe(404);
  });

  it("asks for the secret again when the issuer changes, so a kept one goes to nobody else", async () => {
    const id = await world.connected("oidc");
    const moved = await patch(id, { oidc: { issuer: "https://elsewhere.test" } });
    expect([moved.status, moved.body.error.details.fields]).toEqual([422, { clientSecret: ["Enter the new provider's client secret"] }]);
    expect(world.called.some((u) => u.includes("elsewhere"))).toBe(false);
  });

  it("takes only an issuer that answers as itself, at a public https address", async () => {
    const make = (issuer: string) => world.admin("POST", "/sso/connections", { body: { protocol: "oidc", name: "Okta", oidc: { issuer, clientId: "c", clientSecret: "s" } } });
    for (const issuer of ["http://idp.acme.test", "https://localhost", "https://127.0.0.1", "https://[::1]", "https://10.0.0.8", "https://2130706433", "https://idp.acme.test:8443", "https://user:pw@idp.acme.test", "https://db.internal", "https://idp", "not an address"])
      expect([issuer, (await make(issuer)).status]).toEqual([issuer, 422]);
    expect(world.called).toEqual([]);
    expect(code(await make("https://nobody.test"))).toBe("identity_provider_unreachable");
    world.idp.discovery = { issuer: "https://another.test" };
    expect(code(await make(ISSUER))).toBe("identity_provider_unreachable");
    world.idp.discovery = { token_endpoint: "https://169.254.169.254/token" };
    expect(code(await make(ISSUER))).toBe("identity_provider_unreachable");
    expect(publicHttpsUrl("https://idp.acme.test/tenant")).toBe("https://idp.acme.test/tenant");
  });

  it("reads a certificate as PEM or bare base64, and refuses anything else", async () => {
    const { pem } = certificates().idp;
    const make = (certs: unknown) => world.admin("POST", "/sso/connections", { body: { protocol: "saml", name: "Entra", saml: { entityId: "e", ssoUrl: "https://idp.acme.test/sso", certificates: certs } } });
    const bare = pem.replace(/-----[^-]+-----|\s/g, "");
    for (const certs of [[pem], [bare], [pem, certificates().evil.pem], [pem, bare]]) expect((await make(certs)).status).toBe(201);
    expect((await world.admin("GET", "/sso/connections")).body.data.connections.map((c: { saml: { certificates: string[] } }) => c.saml.certificates.length).sort()).toEqual([1, 1, 1, 2]);
    for (const certs of [[], "x", [certificates().idp.key], ["AAAA"], [bare.slice(0, -8)], [pem, 5]]) expect((await make(certs)).status).toBe(422);
  });

  it("has one active at a time, and starts again as unproven when its provider changes", async () => {
    await world.verified("acme.com");
    const id = await world.connected("oidc");
    const second = await world.connected("saml", { activate: false });
    expect(code(await patch(second, { status: "active" }))).toBe("another_connection_active");
    await signInOnce(id);
    const read = async () => (await world.admin("GET", `/sso/connections/${id}`)).body.data.connection;
    expect((await read()).lastSignInAt).toEqual(expect.any(String));
    await patch(id, { name: "Okta (work)", defaultRole: "builder" });
    expect(await read()).toMatchObject({ name: "Okta (work)", defaultRole: "builder", lastSignInAt: expect.any(String) });
    await patch(id, { oidc: { clientId: "another" } });
    expect((await read()).lastSignInAt).toBeNull();
    for (const body of [{ defaultRole: "admin" }, { defaultRole: "owner" }, { status: "draft" }, { name: " " }, { saml: {} }]) expect((await patch(id, body)).status).toBe(422);
  });

  it("can be a draft that only has our addresses, and is turned on only when it is whole", async () => {
    for (const protocol of ["oidc", "saml"] as const) {
      const made = await world.admin("POST", "/sso/connections", { body: { protocol, name: "Okta" } });
      expect([made.status, made.body.data.connection.status]).toEqual([201, "draft"]);
      const { id, provider } = made.body.data.connection;
      expect(provider.redirectUrl).toContain(id);
      const on = await patch(id, { status: "active" });
      expect([on.status, Object.keys(on.body.error.details.fields)]).toEqual([422, protocol === "oidc" ? ["issuer", "clientId", "clientSecret"] : ["entityId", "ssoUrl", "certificates"]]);
      expect((await patch(id, { name: "Okta 2" })).status).toBe(200);
    }
    expect(world.called).toEqual([]);
    expect((await world.admin("POST", "/sso/connections", { body: { protocol: "saml", name: "x", saml: { entityId: "e" } } })).status).toBe(422);
  });

  it("without a key for secrets, says so and still takes SAML", async () => {
    delete world.env.SSO_ENCRYPTION_KEY;
    const made = await world.admin("POST", "/sso/connections", { body: { protocol: "oidc", name: "Okta", oidc: { issuer: ISSUER, clientId: "c", clientSecret: "s" } } });
    expect([made.status, code(made)]).toEqual([503, "sso_not_configured"]);
    expect((await world.admin("GET", "/sso/connections")).body.data).toMatchObject({ oidcAvailable: false, canChange: true });
    await world.connected("saml");
    expect(world.rows(`SELECT protocol FROM identity_sso_connections WHERE org_id = ?`, ORG)).toEqual([{ protocol: "saml" }]);
  });
});
