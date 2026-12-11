import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

function mockFetch(status: number, data: unknown) {
  const fn = vi.fn(async () =>
    Response.json({ data, meta: { requestId: "req_1", cursor: null } }, { status }),
  );
  return fn;
}

describe("client.agents", () => {
  it("lists, creates, and revokes agent connections", async () => {
    const conn = {
      id: "agc_0123456789abcdef0123456789abcdef",
      orgId: "org_0123456789abcdef0123456789abcdef",
      userId: "usr_1",
      name: "Claude Code",
      access: "write",
      rootPageId: null,
      via: "token",
      tokenPrefix: "kpa_012345",
      oauthClientId: null,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: "2026-12-11T00:00:00.000Z",
    };

    const listFetch = mockFetch(200, { connections: [conn] });
    const listClient = new Keeper({
      baseUrl: "https://api.example.com",
      auth: { type: "bearer", token: "sps_ses_test" },
      fetch: listFetch as unknown as typeof fetch,
    });
    const listRes = await listClient.agents.list("org_1");
    expect(listRes.connections).toEqual([conn]);
    expect(listFetch).toHaveBeenCalledWith(
      "https://api.example.com/v1/organizations/org_1/agent-connections",
      expect.objectContaining({ method: "GET" }),
    );

    const createFetch = mockFetch(201, { connection: conn, token: "kpa_012345.secret" });
    const createClient = new Keeper({
      baseUrl: "https://api.example.com",
      auth: { type: "bearer", token: "sps_ses_test" },
      fetch: createFetch as unknown as typeof fetch,
    });
    const createRes = await createClient.agents.create("org_1", {
      name: "Claude Code",
      access: "write",
    });
    expect(createRes.token).toBe("kpa_012345.secret");
    expect(createFetch).toHaveBeenCalledWith(
      "https://api.example.com/v1/organizations/org_1/agent-connections",
      expect.objectContaining({ method: "POST" }),
    );

    const revokeFetch = mockFetch(200, { id: conn.id, revoked: true });
    const revokeClient = new Keeper({
      baseUrl: "https://api.example.com",
      auth: { type: "bearer", token: "sps_ses_test" },
      fetch: revokeFetch as unknown as typeof fetch,
    });
    const revokeRes = await revokeClient.agents.revoke("org_1", conn.id);
    expect(revokeRes).toEqual({ id: conn.id, revoked: true });
    expect(revokeFetch).toHaveBeenCalledWith(
      `https://api.example.com/v1/organizations/org_1/agent-connections/${conn.id}`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
