import { describe, expect, it } from "vitest";
import { Keeper } from "../index.js";

/** What each call sends: method, path, body. */
async function sent(call: (client: Keeper) => Promise<unknown>): Promise<unknown[]> {
  let got: unknown[] = [];
  const client = new Keeper({
    baseUrl: "https://api.test",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      got = [init!.method, url.pathname, ...(init?.body ? [JSON.parse(String(init.body))] : [])];
      return Response.json({ data: {}, meta: { requestId: "req_1", cursor: null } });
    }) as typeof fetch,
  });
  await call(client);
  return got;
}

describe("single sign-on (KT-6)", () => {
  it("speaks to the domain routes", async () => {
    const base = "/v1/organizations/org_1/domains";
    expect(await sent((c) => c.sso.listDomains("org_1"))).toEqual(["GET", base]);
    expect(await sent((c) => c.sso.addDomain("org_1", "acme.com"))).toEqual(["POST", base, { domain: "acme.com" }]);
    expect(await sent((c) => c.sso.verifyDomain("org_1", "dom_1"))).toEqual(["POST", `${base}/dom_1/verify`]);
    expect(await sent((c) => c.sso.updateDomain("org_1", "dom_1", { requireSso: true }))).toEqual(["PATCH", `${base}/dom_1`, { requireSso: true }]);
    expect(await sent((c) => c.sso.removeDomain("org_1", "dom_1"))).toEqual(["DELETE", `${base}/dom_1`]);
  });

  it("speaks to the connection routes", async () => {
    const base = "/v1/organizations/org_1/sso/connections";
    expect(await sent((c) => c.sso.listConnections("org_1"))).toEqual(["GET", base]);
    expect(await sent((c) => c.sso.createConnection("org_1", { protocol: "saml", name: "Okta" }))).toEqual(["POST", base, { protocol: "saml", name: "Okta" }]);
    expect(await sent((c) => c.sso.getConnection("org_1", "sso_1"))).toEqual(["GET", `${base}/sso_1`]);
    expect(await sent((c) => c.sso.updateConnection("org_1", "sso_1", { status: "active" }))).toEqual(["PATCH", `${base}/sso_1`, { status: "active" }]);
    expect(await sent((c) => c.sso.removeConnection("org_1", "sso_1"))).toEqual(["DELETE", `${base}/sso_1`]);
  });

  it("starts a sign-in, and joins by email domain", async () => {
    const start = { email: "rae@acme.com", returnTo: "https://app.test/auth/callback" };
    expect(await sent((c) => c.auth.ssoStart(start))).toEqual(["POST", "/v1/auth/sso/start", start]);
    expect(await sent((c) => c.auth.joinableWorkspaces())).toEqual(["GET", "/v1/auth/joinable-workspaces"]);
    expect(await sent((c) => c.auth.joinWorkspace("org_1"))).toEqual(["POST", "/v1/auth/joinable-workspaces", { orgId: "org_1" }]);
  });
});
