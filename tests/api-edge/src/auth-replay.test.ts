// Nothing under /v1/auth is stored for a replay. The store keeps an answer by
// its Idempotency-Key and path, not by who asks or what they sent, and these
// answers are a person's own: a session token, a code, a profile.

import { handleAuthRoute } from "@api-edge/auth-facade";
import type { Env } from "@api-edge/env";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const KEY = "550e8400-e29b-41d4-a716-446655440000";
const APP = "https://keeper-web-console-next-stage.cookpool.workers.dev";

function setup(answer: (n: number) => Response) {
  const kept = new Map<string, string>();
  const read: string[] = [];
  const calls: Array<{ path: string; body: string }> = [];
  const env = {
    ENVIRONMENT: "stage",
    IDENTITY_WORKER: {
      fetch: async (url: string, init: RequestInit) => {
        calls.push({ path: new URL(url).pathname, body: init.body ? await new Response(init.body).text() : "" });
        return answer(calls.length);
      },
    },
    IDEMPOTENCY_KV: {
      get: async (k: string) => (read.push(k), kept.get(k) ?? null),
      put: async (k: string, v: string) => void kept.set(k, v),
    },
  } as unknown as Env;
  const send = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
    handleAuthRoute(
      new Request(`https://edge.test${path}`, {
        method,
        headers: { "content-type": "application/json", origin: APP, "idempotency-key": KEY, ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
      "req_1",
      path,
    );
  const answers = () => [...kept.keys(), ...read].filter((k) => k.startsWith("idem:"));
  return { send, calls, answers };
}
beforeEach(() => __resetRateLimitMemoryForTest());

it("a finished sign-in's token does not come back to somebody who sends the same key", async () => {
  const { send, calls, answers } = setup((n) =>
    n === 1
      ? Response.json({ data: { token: "sps_ses_secret" } })
      : Response.json({ error: { code: "precondition_failed", message: "Challenge has already been used" } }, { status: 422 }),
  );
  const path = "/v1/auth/login/complete";
  expect((await send("POST", path, { challengeId: "chl_1", code: "123456" })).status).toBe(200);

  const again = await send("POST", path, { challengeId: "chl_1", code: "000000" });
  expect(again.status).toBe(422);
  expect(await again.text()).not.toContain("sps_");
  expect(calls.map((c) => JSON.parse(c.body).code)).toEqual(["123456", "000000"]);
  expect(answers()).toEqual([]);
});

const SES = `ses_${"0".repeat(32)}`;
const SSO = `sso_${"0".repeat(32)}`;
it.each([
  ["POST", "/v1/auth/login/start"],
  ["POST", "/v1/auth/login/complete"],
  ["POST", "/v1/auth/logout"],
  ["POST", "/v1/auth/sessions/delegate"],
  ["DELETE", `/v1/auth/sessions/${SES}`],
  ["PATCH", "/v1/auth/profile"],
  ["POST", "/v1/auth/sso/start"],
  ["POST", `/v1/auth/sso/saml/${SSO}/acs`],
  ["POST", "/v1/auth/joinable-workspaces"],
])("%s %s reaches identity-worker every time, and its answer is not stored", async (method, path) => {
  const { send, calls, answers } = setup((n) => Response.json({ data: { n } }));
  for (const n of [1, 2]) expect(await (await send(method, path, method === "DELETE" ? undefined : {})).json()).toEqual({ data: { n } });
  expect(calls).toHaveLength(2);
  expect(answers()).toEqual([]);
});

it("ignores a key it would refuse elsewhere, and still counts the request", async () => {
  const { send, calls } = setup(() => Response.json({ data: {} }));
  const statuses: number[] = [];
  for (let i = 0; i < 40; i++) statuses.push((await send("POST", "/v1/auth/login/start", {}, { "idempotency-key": "a".repeat(256) })).status);
  expect(statuses[0]).toBe(200);
  expect(statuses.at(-1)).toBe(429);
  expect(calls.length).toBeLessThan(40);
});
