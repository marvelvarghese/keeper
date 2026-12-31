/// <reference types="@cloudflare/workers-types" />
// keeper-release KR-13: how long a sign-in code works, and how many wrong
// tries it and its address take. On the real migrations, repository and
// router over SQLite: the limits are in the SQL, so a fake would not test them.

import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository } from "@saas/db/identity";
import { createAuthService } from "../../../apps/identity-worker/src/services/auth";
import { createScimWorld, type ScimWorld } from "./helpers/scim-world";
import { createWorld, type World } from "./helpers/sso-world";

const EMAIL = "kim@example.com";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let world: World;
let clock: number;
let auth: ReturnType<typeof createAuthService>;

beforeEach(async () => {
  world = await createWorld();
  clock = Date.parse("2026-12-01T10:00:00.000Z");
  const repo = createIdentityRepository(createSqlExecutor(world.env.PLATFORM_DB!));
  auth = createAuthService({ repo, now: () => new Date(clock) });
});
afterEach(() => world.close());

async function start(email = EMAIL): Promise<{ id: string; code: string; wrong: string }> {
  const r = await auth.startLogin(email);
  if ("error" in r) throw new Error(r.error);
  return { id: r.challengeId, code: r.rawCode, wrong: r.rawCode === "111111" ? "222222" : "111111" };
}
const complete = async (id: string, code: string) => {
  const r = await auth.completeLogin(id, code);
  return "error" in r ? r.error : "signed_in";
};
/** Spends every wrong try of `codes` new codes. */
async function spend(codes: number, email = EMAIL) {
  for (let c = 0; c < codes; c++) {
    const { id, wrong } = await start(email);
    for (let i = 0; i < 5; i++) await complete(id, wrong);
  }
}
/** Wrong tries of earlier codes, beside the limit on codes sent (KR-14). */
async function triedBefore(tries: number) {
  await start();
  world.rows(`UPDATE identity_login_challenges SET failed_attempts = ${tries} WHERE rowid = (SELECT MAX(rowid) FROM identity_login_challenges)`);
}
const outcomes = () => world.rows(`SELECT outcome FROM identity_security_events WHERE event_type = 'login.complete.failed' ORDER BY rowid`).map((r) => r.outcome);
const count = (table: string) => Number(world.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n);
const failed = () => Number(world.rows(`SELECT SUM(failed_attempts) AS n FROM identity_login_challenges`)[0]!.n);

describe("a code's life", () => {
  it("works at 9:59", async () => {
    const { id, code } = await start();
    clock += 10 * MINUTE - 1000;
    expect(await complete(id, code)).toBe("signed_in");
  });

  it.each([["10:00", 0], ["10:01", 1000]])("is refused at %s, and is not used up by it", async (_at, over) => {
    const { id, code } = await start();
    clock += 10 * MINUTE + over;
    expect(await complete(id, code)).toBe("precondition_failed");
    expect(outcomes()).toEqual(["expired_challenge"]);
    expect(count("identity_sessions")).toBe(0);
    expect(world.rows(`SELECT consumed_at FROM identity_login_challenges`)).toEqual([{ consumed_at: null }]);
  });

  it("works once", async () => {
    const { id, code } = await start();
    expect(await complete(id, code)).toBe("signed_in");
    expect(await complete(id, code)).toBe("precondition_failed");
    expect(outcomes()).toEqual(["already_consumed"]);
    expect(count("identity_sessions")).toBe(1);
  });

  it("works once when sent twice together", async () => {
    const { id, code } = await start();
    const answers = await Promise.all([complete(id, code), complete(id, code), complete(id, code)]);
    expect(answers.sort()).toEqual(["precondition_failed", "precondition_failed", "signed_in"]);
    expect(count("identity_sessions")).toBe(1);
  });
});

describe("a code's wrong tries", () => {
  it("takes the right code after four", async () => {
    const { id, code, wrong } = await start();
    for (let i = 0; i < 4; i++) expect(await complete(id, wrong)).toBe("not_found");
    expect(await complete(id, code)).toBe("signed_in");
  });

  it("stops after five, for the right code too, with one answer for both", async () => {
    const { id, code, wrong } = await start();
    for (let i = 0; i < 4; i++) expect(await complete(id, wrong)).toBe("not_found");
    expect(await complete(id, wrong)).toBe("precondition_failed");
    const right = await auth.completeLogin(id, code);
    expect(right).toEqual(await auth.completeLogin(id, wrong));
    expect(right).toEqual({ error: "precondition_failed", message: expect.stringContaining("Ask for a new one") });
    expect(outcomes()).toEqual([...Array(5).fill("invalid_code_or_challenge"), "too_many_tries", "too_many_tries"]);
    expect(count("identity_sessions")).toBe(0);
  });

  it("counts tries sent together, and gives none for free", async () => {
    const { id, code, wrong } = await start();
    const answers = await Promise.all(Array.from({ length: 40 }, () => complete(id, wrong)));
    expect(answers.filter((a) => a === "not_found")).toHaveLength(4);
    expect(failed()).toBe(5);
    expect(outcomes().filter((o) => o === "invalid_code_or_challenge")).toHaveLength(5);
    expect(await complete(id, code)).toBe("precondition_failed");
  });

  it("does not count against another code, and a new code works", async () => {
    await spend(1);
    const { id, code } = await start();
    expect(await complete(id, code)).toBe("signed_in");
  });
});

describe("an address's wrong tries", () => {
  it("pause its codes after fifty in an hour, those already sent included", async () => {
    const early = await start();
    await triedBefore(45);
    const { id, wrong } = await start();
    for (let i = 0; i < 4; i++) await complete(id, wrong);
    expect(await auth.startLogin(EMAIL)).not.toHaveProperty("error");
    await complete(id, wrong);
    expect(await auth.startLogin(EMAIL)).toEqual({ error: "sign_in_paused", message: expect.any(String) });
    expect(await complete(early.id, early.code)).toBe("precondition_failed");
    expect(outcomes().pop()).toBe("address_paused");
    expect(world.rows(`SELECT outcome FROM identity_security_events WHERE event_type = 'login.challenge.refused'`)).toEqual([{ outcome: "address_paused" }]);
  });

  it("are every try of as many codes as an address gets in an hour", async () => {
    await spend(10);
    expect(failed()).toBe(50);
    expect(await auth.startLogin(EMAIL)).toEqual({ error: "sign_in_paused", message: expect.any(String) });
  });

  it("are bounded over codes asked for first and tried together", async () => {
    await triedBefore(20);
    const codes = [];
    // KR-14: with the one before, as many codes as an address gets in an hour.
    for (let i = 0; i < 9; i++) codes.push(await start());
    await Promise.all(codes.flatMap(({ id, wrong }) => Array.from({ length: 5 }, () => complete(id, wrong))));
    expect(failed()).toBe(50);
  });

  it("touch no other address", async () => {
    await spend(10);
    const { id, code } = await start("lee@example.com");
    expect(await complete(id, code)).toBe("signed_in");
  });

  it("age out after the hour", async () => {
    await spend(10);
    expect(await auth.startLogin(EMAIL)).toHaveProperty("error", "sign_in_paused");
    clock += HOUR + 1;
    const { id, code } = await start();
    expect(await complete(id, code)).toBe("signed_in");
  });

  it("stop at a hundred and twenty in a day", async () => {
    await triedBefore(20);
    for (let i = 0; i < 40; i++) {
      const started = await auth.startLogin(EMAIL);
      if (!("error" in started)) for (let t = 0; t < 5; t++) await auth.completeLogin(started.challengeId, started.rawCode === "111111" ? "222222" : "111111");
      clock += 30 * MINUTE;
    }
    expect(failed()).toBe(120);
    clock += 24 * HOUR;
    const { id, code } = await start();
    expect(await complete(id, code)).toBe("signed_in");
  });

  it("leave open sessions and the other ways in alone", async () => {
    // The repository holds a session's end against the real time, not `clock`,
    // and it lives 30 days: made on a fixed day it was over on 31 Dec 2026.
    clock = Date.now();
    const first = await start();
    const session = await auth.completeLogin(first.id, first.code);
    if ("error" in session) throw new Error(session.error);
    await triedBefore(50);
    expect(await auth.startLogin(EMAIL)).toHaveProperty("error", "sign_in_paused");
    expect(await auth.getSession(session.token)).toHaveProperty("user.email", EMAIL);
    expect(await auth.loginWithOAuth({ provider: "google", subject: "g-1", email: EMAIL, emailVerified: true, displayName: null })).toHaveProperty("user.email", EMAIL);
  });
});

describe("what a stranger is told", () => {
  it("is the same for an address with an account and one without", async () => {
    await start("known@example.com");
    const shape = async (email: string) => {
      const started = await world.send("POST", "/v1/auth/login/start", { body: { email } });
      const { challengeId, delivery } = started.body.data;
      const bad = delivery.code === "111111" ? "222222" : "111111";
      const answers = [];
      for (let i = 0; i < 6; i++) {
        const { status, body } = await world.send("POST", "/v1/auth/login/complete", { body: { challengeId, code: bad } });
        answers.push([status, body.error.code, body.error.message, body.error.details]);
      }
      return [started.status, Object.keys(started.body.data).sort(), answers];
    };
    const known = await shape("known@example.com");
    expect(known).toEqual(await shape("nobody@example.com"));
    expect((known[2] as unknown[][]).map(([status]) => status)).toEqual([404, 404, 404, 404, 422, 422]);
  });

  it("is that codes are paused, for either", async () => {
    clock = Date.now();
    for (const email of ["known@example.com", "nobody@example.com"]) {
      await spend(10, email);
      const { status, body } = await world.send("POST", "/v1/auth/login/start", { body: { email } });
      expect([status, body.error.code]).toEqual([429, "sign_in_paused"]);
    }
  });
});

describe("through the edge", () => {
  let scim: ScimWorld;
  beforeEach(async () => {
    scim = await createScimWorld();
  });
  afterEach(() => scim.close());

  it("limits both routes per client, and only them", async () => {
    const ask = (path: string, i: number) => scim.call("POST", path, `made-up-${i}`, {}, { "CF-Connecting-IP": `2001:db8:1:2::${i}` });
    // Without the limiter's stores the edge admits, so it is given one here.
    const store = new Map<string, string>();
    scim.edgeEnv.IDEMPOTENCY_KV = { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) };
    const statuses = [];
    for (let i = 1; i <= 12; i++) statuses.push((await ask(i % 2 ? "/v1/auth/login/start" : "/v1/auth/login/complete", i)).status);
    expect(statuses).toEqual([...Array(10).fill(422), 429, 429]);
    expect((await ask("/v1/auth/logout", 13)).status).toBe(401);
  });

  it("keeps no answer to a code: the same request again is refused", async () => {
    const store = new Map<string, string>();
    scim.edgeEnv.IDEMPOTENCY_KV = { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) };
    const started = await scim.call("POST", "/v1/auth/login/start", null, { email: "new@example.org" });
    const body = { challengeId: started.body.data.challengeId, code: started.body.data.delivery.code };
    const send = () => scim.call("POST", "/v1/auth/login/complete", null, body, { "idempotency-key": "550e8400-e29b-41d4-a716-446655440000" });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(422);
    expect([...store.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
  });

  it("signs a new person up, says who they are, and signs them out", async () => {
    const started = await scim.call("POST", "/v1/auth/login/start", null, { email: "new@example.org" });
    const done = await scim.call("POST", "/v1/auth/login/complete", null, { challengeId: started.body.data.challengeId, code: started.body.data.delivery.code, intent: "invite" });
    expect(done.status).toBe(200);
    const { token } = done.body.data;
    expect((await scim.call("GET", "/v1/auth/session", token)).body.data.user.email).toBe("new@example.org");
    expect((await scim.call("POST", "/v1/auth/logout", token)).status).toBe(200);
    expect((await scim.call("GET", "/v1/auth/session", token)).status).toBe(401);
  });
});
