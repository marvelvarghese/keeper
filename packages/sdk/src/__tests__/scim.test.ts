import { expect, it } from "vitest";
import { Keeper } from "../index.js";

it("speaks to the SCIM token routes (KT-7)", async () => {
  const sent: unknown[] = [];
  const client = new Keeper({
    baseUrl: "https://api.test",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      sent.push([init!.method, url.pathname, ...(init?.body ? [JSON.parse(String(init.body))] : [])]);
      return Response.json({ data: {}, meta: { requestId: "req_1", cursor: null } });
    }) as typeof fetch,
  });
  await client.scim.listTokens("org_1");
  await client.scim.createToken("org_1", { label: "Okta" });
  await client.scim.revokeToken("org_1", "scim_1");
  const base = "/v1/organizations/org_1/scim/tokens";
  expect(sent).toEqual([["GET", base], ["POST", base, { label: "Okta" }], ["DELETE", `${base}/scim_1`]]);
});
