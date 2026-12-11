import { route } from "@pages-worker/router";
import { sha256Hex } from "@pages-worker/agent-tokens";
import {
  BUILDER,
  createWorld,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
  OUTSIDER,
  OWNER,
  VIEWER,
  type Actor,
  type Envelope,
  type World,
} from "./harness.js";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createPage(actor: Actor = OWNER, org = ORG_A_PUBLIC): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title: "Root" }, actor, org });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function resolveInternal(
  token: string,
  opts: { host?: string; caller?: string | null } = {},
): Promise<{ status: number; body: Envelope }> {
  const host = opts.host ?? "pages.internal";
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": "req_resolve",
  };
  if (opts.caller !== null) {
    headers["x-internal-caller"] = opts.caller ?? "mcp-worker";
  }
  const req = new Request(`https://${host}/v1/internal/pages/agent-connections/resolve`, {
    method: "POST",
    headers,
    body: JSON.stringify({ token }),
  });
  const res = await route(req, world.env);
  return { status: res.status, body: (await res.json()) as Envelope };
}

describe("agent-connections", () => {
  it("creates a token connection once, stores only SHA-256 hash, and omits token on list", async () => {
    const res = await world.call("POST", "/agent-connections", {
      actor: BUILDER,
      body: { name: "Claude Code", access: "write" },
    });
    expect(res.status).toBe(201);
    const { connection, token } = res.body.data as {
      connection: Record<string, unknown>;
      token: string;
    };
    expect(connection.id).toMatch(/^agc_[0-9a-f]{32}$/);
    expect(connection.name).toBe("Claude Code");
    expect(connection.access).toBe("write");
    expect(connection.via).toBe("token");
    expect(connection.rootPageId).toBeNull();
    expect(token).toMatch(/^kpa_[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/);
    expect(connection.tokenPrefix).toBe(token.slice(0, 10));
    expect("tokenHash" in connection).toBe(false);

    // DB stores only SHA-256 of the secret, never the raw token.
    const secret = token.split(".")[1]!;
    const expectedHash = await sha256Hex(secret);
    const row = world.database.db
      .prepare("SELECT token_hash, token_prefix FROM kp_agent_connections")
      .get() as { token_hash: string; token_prefix: string };
    expect(row.token_hash).toBe(expectedHash);
    expect(row.token_hash).not.toContain(secret);
    expect(row.token_prefix).toBe(token.slice(0, 10));

    // List never exposes the secret token.
    const list = await world.call("GET", "/agent-connections", { actor: BUILDER });
    expect(list.status).toBe(200);
    expect(list.body.data.connections).toHaveLength(1);
    expect(list.body.data.connections[0].id).toBe(connection.id);
    expect(list.body.data.connections[0].token).toBeUndefined();
    expect(list.body.data.connections[0].tokenHash).toBeUndefined();
  });

  it("allows a viewer to create read connections only, refusing write with 404", async () => {
    const readRes = await world.call("POST", "/agent-connections", {
      actor: VIEWER,
      body: { name: "Read Bot", access: "read" },
    });
    expect(readRes.status).toBe(201);

    const writeRes = await world.call("POST", "/agent-connections", {
      actor: VIEWER,
      body: { name: "Write Bot", access: "write" },
    });
    expect(writeRes.status).toBe(404);
  });

  it("scopes list and revoke to own connections for builders, and all for owner/admin", async () => {
    const b = await world.call("POST", "/agent-connections", {
      actor: BUILDER,
      body: { name: "Builder Agent", access: "write" },
    });
    const o = await world.call("POST", "/agent-connections", {
      actor: OWNER,
      body: { name: "Owner Agent", access: "write" },
    });
    const builderConnId = b.body.data.connection.id as string;
    const ownerConnId = o.body.data.connection.id as string;

    // Builder sees only their own.
    const builderList = await world.call("GET", "/agent-connections", { actor: BUILDER });
    expect(builderList.status).toBe(200);
    expect(builderList.body.data.connections.map((c: { id: string }) => c.id)).toEqual([
      builderConnId,
    ]);

    // Owner sees both.
    const ownerList = await world.call("GET", "/agent-connections", { actor: OWNER });
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.data.connections).toHaveLength(2);

    // Builder cannot revoke owner's connection.
    const denyRevoke = await world.call("DELETE", `/agent-connections/${ownerConnId}`, {
      actor: BUILDER,
    });
    expect(denyRevoke.status).toBe(404);

    // Owner can revoke builder's connection.
    const ownerRevoke = await world.call("DELETE", `/agent-connections/${builderConnId}`, {
      actor: OWNER,
    });
    expect(ownerRevoke.status).toBe(200);
    expect(ownerRevoke.body.data).toEqual({ id: builderConnId, revoked: true });

    // Second revoke answers 404.
    const secondRevoke = await world.call("DELETE", `/agent-connections/${builderConnId}`, {
      actor: OWNER,
    });
    expect(secondRevoke.status).toBe(404);

    // Outsider cannot list or create.
    expect((await world.call("GET", "/agent-connections", { actor: OUTSIDER })).status).toBe(404);
  });

  it("validates rootPageId belongs to the org and is not trashed", async () => {
    const pageA = await createPage(OWNER, ORG_A_PUBLIC);
    const pageB = await createPage(OUTSIDER, ORG_B_PUBLIC);

    const ok = await world.call("POST", "/agent-connections", {
      actor: OWNER,
      body: { name: "Scoped", access: "read", rootPageId: pageA },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.data.connection.rootPageId).toBe(pageA);

    // Page from another org -> 404.
    const crossOrg = await world.call("POST", "/agent-connections", {
      actor: OWNER,
      body: { name: "Cross", access: "read", rootPageId: pageB },
    });
    expect(crossOrg.status).toBe(404);

    // Trashed page -> 404.
    await world.call("DELETE", `/pages/${pageA}`, { actor: OWNER });
    const trashed = await world.call("POST", "/agent-connections", {
      actor: OWNER,
      body: { name: "Trashed", access: "read", rootPageId: pageA },
    });
    expect(trashed.status).toBe(404);
  });

  it("guards via=oauth to mcp-worker internal calls and omits token", async () => {
    // Public / non-mcp caller cannot mint via=oauth.
    const refused = await world.call("POST", "/agent-connections", {
      actor: OWNER,
      body: { name: "Claude", access: "write", via: "oauth", oauthClientId: "cli_123" },
    });
    expect(refused.status).toBe(404);

    // Internal mcp-worker caller can mint via=oauth without a token.
    const req = new Request(`https://pages.internal/v1/organizations/${ORG_A_PUBLIC}/agent-connections`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-request-id": "req_oauth",
        "x-internal-caller": "mcp-worker",
        "x-actor-subject-id": OWNER.subjectId,
        "x-actor-subject-type": OWNER.subjectType,
      },
      body: JSON.stringify({
        name: "Claude Desktop",
        access: "write",
        via: "oauth",
        oauthClientId: "cli_123",
      }),
    });
    const res = await route(req, world.env);
    expect(res.status).toBe(201);
    const body = (await res.json()) as Envelope;
    expect(body.data.connection.via).toBe("oauth");
    expect(body.data.connection.oauthClientId).toBe("cli_123");
    expect(body.data.connection.tokenPrefix).toBeNull();
    expect(body.data.token).toBeUndefined();
  });

  it("resolves valid tokens only for mcp-worker over pages.internal and rejects tampered/revoked", async () => {
    const created = await world.call("POST", "/agent-connections", {
      actor: OWNER,
      body: { name: "CLI", access: "write" },
    });
    const { connection, token } = created.body.data as {
      connection: { id: string };
      token: string;
    };

    // Guard: wrong host or wrong/missing x-internal-caller -> 404.
    expect((await resolveInternal(token, { host: "evil.example.com" })).status).toBe(404);
    expect((await resolveInternal(token, { caller: null })).status).toBe(404);
    expect((await resolveInternal(token, { caller: "api-edge" })).status).toBe(404);

    // Valid resolve -> 200.
    const ok = await resolveInternal(token);
    expect(ok.status).toBe(200);
    expect(ok.body.data.connection.id).toBe(connection.id);
    expect(ok.body.data.connection.userId).toBe(OWNER.subjectId);

    // Tampered secret -> 404.
    const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect((await resolveInternal(flipped)).status).toBe(404);

    // Malformed token -> 404.
    expect((await resolveInternal("sps_ses_not_an_agent_token")).status).toBe(404);

    // Revoked connection -> 404.
    await world.call("DELETE", `/agent-connections/${connection.id}`, { actor: OWNER });
    expect((await resolveInternal(token)).status).toBe(404);
  });
});
