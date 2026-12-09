import type { Env } from "../../../apps/identity-worker/src/env";
import {
  ensureFirstWorkspace,
  firstWorkspaceFallbackSlug,
  firstWorkspaceName,
  firstWorkspaceSlug,
  isFirstWorkspaceEnabled,
} from "../../../apps/identity-worker/src/first-workspace";

// A minimal Fetcher shape — the ambient `Fetcher` global is avoided so this file
// type-checks whether run alone or as part of the full suite.
interface FetcherLike {
  fetch(input: string | Request | URL, init?: RequestInit): Promise<Response>;
  connect?: unknown;
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: { name?: string; slug?: string };
}

function recordingFetcher(
  responder: (call: Call, index: number) => Response,
): { fetcher: FetcherLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: FetcherLike = {
    fetch(input, init) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      const call: Call = { url, method: init?.method ?? "GET", headers };
      if (typeof init?.body === "string") {
        call.body = JSON.parse(init.body) as { name?: string; slug?: string };
      }
      calls.push(call);
      return Promise.resolve(responder(call, calls.length - 1));
    },
  };
  return { fetcher, calls };
}

function envWith(
  fetcher: FetcherLike | undefined,
  vars: { solo?: boolean; firstWorkspace?: boolean } = { firstWorkspace: true },
): Env {
  return {
    ...(vars.solo ? { SOLO_MODE: "true" } : { SOLO_MODE: "false" }),
    ...(vars.firstWorkspace ? { FIRST_WORKSPACE: "true" } : {}),
    ...(fetcher ? { MEMBERSHIP_WORKER: fetcher } : {}),
  } as unknown as Env;
}

function listResponse(orgs: unknown[]): Response {
  return Response.json({ data: { organizations: orgs }, meta: { requestId: "r", cursor: null } });
}
function created(): Response {
  return Response.json({ data: { organization: { id: "org_1" } } }, { status: 201 });
}
function conflict(): Response {
  return Response.json({ error: { code: "conflict" } }, { status: 409 });
}

// Membership's slug rule (apps/membership-worker create-organization.ts).
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

const USER_ID = "usr_1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6";
const USER = { id: USER_ID, email: "ada@example.com", displayName: "Ada Lovelace" };

describe("isFirstWorkspaceEnabled", () => {
  it('is true only for the exact string "true"', () => {
    expect(isFirstWorkspaceEnabled({ FIRST_WORKSPACE: "true" } as Env)).toBe(true);
    expect(isFirstWorkspaceEnabled({} as Env)).toBe(false);
    expect(isFirstWorkspaceEnabled({ FIRST_WORKSPACE: "false" } as Env)).toBe(false);
    expect(isFirstWorkspaceEnabled({ FIRST_WORKSPACE: "1" } as Env)).toBe(false);
  });

  it("is its own switch: SOLO_MODE does not turn it on", () => {
    expect(isFirstWorkspaceEnabled({ SOLO_MODE: "true" } as Env)).toBe(false);
  });
});

describe("firstWorkspaceName", () => {
  it("is \"<display name>'s workspace\"", () => {
    expect(firstWorkspaceName(USER)).toBe("Ada Lovelace's workspace");
  });

  it("falls back to the email local part, then to 'My workspace'", () => {
    expect(firstWorkspaceName({ id: "u", email: "ada@example.com" })).toBe("ada's workspace");
    expect(firstWorkspaceName({ id: "u", email: "ada@example.com", displayName: "  " })).toBe(
      "ada's workspace",
    );
    expect(firstWorkspaceName({ id: "u", email: "ada@example.com", displayName: null })).toBe(
      "ada's workspace",
    );
    expect(firstWorkspaceName({ id: "u", email: "@nolocal" })).toBe("My workspace");
  });

  it("fits membership's 100-character name limit and keeps the suffix", () => {
    const name = firstWorkspaceName({ id: "u", email: "e@e.com", displayName: "x".repeat(200) });
    expect(name.length).toBe(100);
    expect(name.endsWith("'s workspace")).toBe(true);
  });
});

describe("firstWorkspaceSlug", () => {
  it("is the owner's name plus the first 8 characters of the user id", () => {
    expect(firstWorkspaceSlug(USER)).toBe("ada-lovelace-1a2b3c4d");
  });

  it("is deterministic (what makes concurrent sign-ins collide instead of duplicating)", () => {
    expect(firstWorkspaceSlug(USER)).toBe(firstWorkspaceSlug({ ...USER }));
  });

  it("differs between two users with the same name", () => {
    const other = { ...USER, id: "usr_ffffffff5e6f47a8b9c0d1e2f3a4b5c6" };
    expect(firstWorkspaceSlug(other)).toBe("ada-lovelace-ffffffff");
    expect(firstWorkspaceSlug(other)).not.toBe(firstWorkspaceSlug(USER));
  });

  it("uses the email local part without a display name, and folds accents", () => {
    expect(firstWorkspaceSlug({ id: USER_ID, email: "Ada.L+notes@example.com" })).toBe(
      "ada-l-notes-1a2b3c4d",
    );
    expect(firstWorkspaceSlug({ ...USER, displayName: "José Ångström" })).toBe(
      "jose-angstrom-1a2b3c4d",
    );
  });

  it("falls back to 'workspace' when the name has nothing a slug can hold", () => {
    expect(firstWorkspaceSlug({ id: USER_ID, email: "@nolocal", displayName: "李雷" })).toBe(
      "workspace-1a2b3c4d",
    );
    // …and to the email when only the display name is unusable.
    expect(firstWorkspaceSlug({ ...USER, displayName: "李雷" })).toBe("ada-1a2b3c4d");
  });

  it.each([
    ["a long name", { ...USER, displayName: "Wolfeschlegelsteinhausenbergerdorff ".repeat(4) }],
    ["a name ending in punctuation", { ...USER, displayName: "Ada -- " }],
    ["a name that is cut on a hyphen", { ...USER, displayName: `${"a".repeat(39)} b` }],
    ["a one-letter name", { ...USER, displayName: "A" }],
    ["an odd user id", { id: "USR_" + "A".repeat(80), email: "a@b.c", displayName: "Ada" }],
    ["an empty user id", { id: "", email: "a@b.c", displayName: "Ada" }],
  ])("satisfies membership's slug rule for %s", (_label, user) => {
    for (const slug of [firstWorkspaceSlug(user), firstWorkspaceFallbackSlug(user)]) {
      expect(slug).toMatch(SLUG_RE);
      expect(slug.length).toBeGreaterThanOrEqual(2);
      expect(slug.length).toBeLessThanOrEqual(63);
    }
  });
});

describe("firstWorkspaceFallbackSlug", () => {
  it("carries the whole user id, so no other user can produce it", () => {
    expect(firstWorkspaceFallbackSlug(USER)).toBe("ada-lovelace-1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6");
    expect(firstWorkspaceFallbackSlug(USER)).not.toBe(firstWorkspaceSlug(USER));
  });

  it("shortens the name, never the id, to fit 63 characters", () => {
    const slug = firstWorkspaceFallbackSlug({ ...USER, displayName: "n".repeat(80) });
    expect(slug.length).toBe(63);
    expect(slug.endsWith("-1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6")).toBe(true);
  });
});

describe("ensureFirstWorkspace (SOLO_MODE off, FIRST_WORKSPACE on — as shipped)", () => {
  it("creates the workspace when the user belongs to no organization", async () => {
    const { fetcher, calls } = recordingFetcher((call) =>
      call.method === "GET" ? listResponse([]) : created(),
    );
    await ensureFirstWorkspace(envWith(fetcher), "req_42", USER);

    expect(calls).toHaveLength(2);
    const [list, create] = [calls[0]!, calls[1]!];
    expect(list.method).toBe("GET");
    expect(list.url).toBe("https://membership.internal/v1/organizations?limit=1");
    expect(create.method).toBe("POST");
    expect(create.url).toBe("https://membership.internal/v1/organizations");
    expect(create.body).toEqual({ name: "Ada Lovelace's workspace", slug: "ada-lovelace-1a2b3c4d" });
    // The actor headers api-edge would set: membership makes this user the owner.
    for (const call of calls) {
      expect(call.headers["x-request-id"]).toBe("req_42");
      expect(call.headers["x-actor-subject-id"]).toBe(USER.id);
      expect(call.headers["x-actor-subject-type"]).toBe("user");
      expect(call.headers["x-actor-email"]).toBe(USER.email);
    }
  });

  it("creates nothing for a user who already belongs to an organization", async () => {
    const { fetcher, calls } = recordingFetcher(() =>
      listResponse([{ id: "org_1", slug: "someone-elses-team" }]),
    );
    await ensureFirstWorkspace(envWith(fetcher), "req_7", USER);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
  });

  it.each([
    ["membership answers 500", () => new Response("boom", { status: 500 })],
    ["the list is not JSON", () => new Response("<html>", { status: 200 })],
    ["the list has no organizations array", () => Response.json({ data: {} })],
  ])("creates nothing when it cannot tell (%s)", async (_label, respond) => {
    // Unlike Solo, a second organization is allowed here, so "unknown" must not
    // be read as "none": that would hand an extra workspace to an existing user.
    const { fetcher, calls } = recordingFetcher(() => respond());
    await ensureFirstWorkspace(envWith(fetcher), "req_1", USER);
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("treats a 409 as success when a concurrent sign-in created the workspace", async () => {
    let lists = 0;
    const { fetcher, calls } = recordingFetcher((call) => {
      if (call.method === "POST") return conflict();
      lists += 1;
      return lists === 1 ? listResponse([]) : listResponse([{ id: "org_1" }]);
    });
    await ensureFirstWorkspace(envWith(fetcher), "req_1", USER);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "GET"]);
  });

  it("retries once with the whole-id slug when someone else holds the slug", async () => {
    const { fetcher, calls } = recordingFetcher((call) => {
      if (call.method === "GET") return listResponse([]);
      return call.body?.slug === "ada-lovelace-1a2b3c4d" ? conflict() : created();
    });
    await ensureFirstWorkspace(envWith(fetcher), "req_1", USER);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "GET", "POST"]);
    expect(calls[3]!.body).toEqual({
      name: "Ada Lovelace's workspace",
      slug: "ada-lovelace-1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6",
    });
  });

  it("stops after the one retry", async () => {
    const { fetcher, calls } = recordingFetcher((call) =>
      call.method === "GET" ? listResponse([]) : conflict(),
    );
    await ensureFirstWorkspace(envWith(fetcher), "req_1", USER);
    expect(calls).toHaveLength(4);
  });

  it("never throws when membership is unreachable, and needs no binding", async () => {
    const down: FetcherLike = { fetch: () => Promise.reject(new Error("connection refused")) };
    await expect(ensureFirstWorkspace(envWith(down), "req_9", USER)).resolves.toBeUndefined();
    await expect(ensureFirstWorkspace(envWith(undefined), "req_9", USER)).resolves.toBeUndefined();
  });
});

describe("ensureFirstWorkspace — the switches", () => {
  it("does nothing, and asks nothing, when both switches are off", async () => {
    const { fetcher, calls } = recordingFetcher(() => listResponse([]));
    await ensureFirstWorkspace(envWith(fetcher, { firstWorkspace: false }), "req_1", USER);
    expect(calls).toHaveLength(0);
  });

  it("under SOLO_MODE provisions the Solo personal organization, not a workspace", async () => {
    const { fetcher, calls } = recordingFetcher((call) =>
      call.method === "GET" ? listResponse([]) : created(),
    );
    await ensureFirstWorkspace(envWith(fetcher, { solo: true, firstWorkspace: true }), "req_1", USER);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toEqual({
      name: "Ada Lovelace",
      slug: "personal-usr-1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6",
    });
  });
});
