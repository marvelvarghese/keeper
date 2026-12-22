import { describe, expect, it } from "vitest";
import { Keeper } from "../index.js";

/** What each call sends: method, path with query, body. */
async function sent(call: (client: Keeper) => Promise<unknown>): Promise<[string, string, unknown]> {
  let got: [string, string, unknown] | undefined;
  const client = new Keeper({
    baseUrl: "https://api.test",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      got = [init!.method!, url.pathname + url.search, init?.body ? JSON.parse(String(init.body)) : undefined];
      return Response.json({ data: {}, meta: { requestId: "req_1", cursor: null } });
    }) as typeof fetch,
  });
  await call(client);
  return got!;
}

describe("workspace settings and the audit log (KT-5)", () => {
  it("reads, changes and unpublishes", async () => {
    const base = "/v1/organizations/org_1/workspace-settings";
    expect(await sent((c) => c.workspaceSettings.get("org_1"))).toEqual(["GET", base, undefined]);
    expect(await sent((c) => c.workspaceSettings.update("org_1", { exportAllowed: false }))).toEqual(["PATCH", base, { exportAllowed: false }]);
    expect((await sent((c) => c.workspaceSettings.unpublishAll("org_1"))).slice(0, 2)).toEqual(["POST", `${base}/unpublish-all`]);
  });

  it("asks for every connection, and for one kind of audit entry", async () => {
    expect((await sent((c) => c.agents.listAll("org_1")))[1]).toBe("/v1/organizations/org_1/agent-connections?revoked=1");
    const [, path] = await sent((c) => c.events.listAuditEntriesPage("org_1", { by: "org", kind: "sharing", actorId: "usr_1" }).catch(() => undefined));
    const query = new URL(path, "https://api.test").searchParams;
    expect([query.get("kind"), query.get("actorId")]).toEqual(["sharing", "usr_1"]);
  });
});
