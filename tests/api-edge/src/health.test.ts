// keeper-release KR-21: GET /health, through the Worker's entry.

import type { Env } from "@api-edge/env";
import worker from "@api-edge/index";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const env = { ENVIRONMENT: "test" } as Env;
const ask = (ip: string) => worker.fetch(new Request("https://api.example.com/health", { headers: { "CF-Connecting-IP": ip } }), env);

beforeEach(() => __resetRateLimitMemoryForTest());

it("answers without a session, 120 times a minute for one address", async () => {
  const first = await ask("203.0.113.1");
  expect([first.status, ((await first.json()) as { service: string }).service]).toEqual([200, "api-edge"]);
  for (let i = 1; i < 120; i += 1) expect((await ask("203.0.113.1")).status).toBe(200);
  expect((await ask("203.0.113.1")).status).toBe(429);
  expect((await ask("203.0.113.2")).status).toBe(200);
});
