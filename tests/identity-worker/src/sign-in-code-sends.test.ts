/// <reference types="@cloudflare/workers-types" />
// keeper-release KR-14: codes of six and eight digits, and how many are sent.
// On the real migrations, repository and routers over SQLite, as in
// sign-in-codes.test.ts: the limits are in the SQL.

import { createSqlExecutor } from "@saas/db/d1";
import { CODES_PER_ADDRESS, CODES_PER_ADDRESS_FROM_ONE_NETWORK, CODES_PER_NETWORK, createIdentityRepository } from "@saas/db/identity";
import { CLIENT_NETWORK_HEADER, type SignInCodeLength } from "@saas/contracts/auth";
import worker from "../../../apps/identity-worker/src/index";
import { generateCode } from "../../../apps/identity-worker/src/ids";
import { createAuthService } from "../../../apps/identity-worker/src/services/auth";
import { clearOldCodeNetworks } from "../../../apps/identity-worker/src/sign-in-history";
import { __resetRateLimitMemoryForTest } from "../../../apps/api-edge/src/rate-limit";
import { createScimWorld } from "./helpers/scim-world";
import { createWorld, type World } from "./helpers/sso-world";

const EMAIL = "kim@example.com";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HERE = "192.0.2.1";

let world: World;
let clock: number;
beforeEach(async () => {
  world = await createWorld();
  clock = Date.parse("2026-12-01T10:00:00.000Z");
});
afterEach(() => world.close());

const service = (clientNetwork: string | null = null, codeLength?: SignInCodeLength) =>
  createAuthService({
    repo: createIdentityRepository(createSqlExecutor(world.env.PLATFORM_DB!)),
    now: () => new Date(clock),
    ctx: { clientNetwork },
    ...(codeLength ? { codeLength } : {}),
  });
const start = (email = EMAIL, network: string | null = null) => service(network).startLogin(email);
async function sent(email = EMAIL, network: string | null = null) {
  const r = await start(email, network);
  if ("error" in r) throw new Error(r.message);
  return r;
}
const wait = (r: Awaited<ReturnType<typeof start>>) => ("error" in r ? [r.error, r.retryAfterSeconds] : "sent");
const count = (where = "1 = 1") => Number(world.rows(`SELECT COUNT(*) AS n FROM identity_login_challenges WHERE ${where}`)[0]!.n);
const refusals = () => world.rows(`SELECT outcome FROM identity_security_events WHERE event_type = 'login.challenge.refused' ORDER BY rowid`).map((r) => r.outcome);

describe("a code's length", () => {
  it.each([6, 8] as const)("is %s digits when asked for, and it signs in", async (length) => {
    const auth = service(null, length);
    const r = await auth.startLogin(EMAIL);
    if ("error" in r) throw new Error(r.error);
    expect(r).toMatchObject({ codeLength: length, rawCode: expect.stringMatching(new RegExp(`^\\d{${length}}$`)) });
    expect(await auth.completeLogin(r.challengeId, r.rawCode)).toHaveProperty("token");
  });

  it("keeps leading zeros and never leaves the range", () => {
    for (const length of [6, 8] as const) for (let i = 0; i < 2000; i++) expect(generateCode(length)).toMatch(new RegExp(`^\\d{${length}}$`));
  });

  it("may change while a code is on its way", async () => {
    for (const [before, after] of [[6, 8], [8, 6]] as const) {
      const r = await service(null, before).startLogin(EMAIL);
      if ("error" in r) throw new Error(r.error);
      expect(await service(null, after).completeLogin(r.challengeId, r.rawCode)).toHaveProperty("token");
    }
  });

  it("is told to somebody whose field takes fewer, without using up a try", async () => {
    const auth = service(null, 8);
    const r = await auth.startLogin(EMAIL);
    if ("error" in r) throw new Error(r.error);
    for (let i = 0; i < 20; i++) {
      expect(await auth.completeLogin(r.challengeId, r.rawCode.slice(0, 6))).toEqual({ error: "wrong_code_length", message: expect.stringMatching(/has 8 digits.*Reload.*open it again/) });
    }
    expect(count("failed_attempts > 0 OR consumed_at IS NOT NULL")).toBe(0);
    expect(await auth.completeLogin(r.challengeId, r.rawCode)).toHaveProperty("token");
  });

  it("changes nothing about the tries a code of eight takes", async () => {
    const auth = service(null, 8);
    const r = await auth.startLogin(EMAIL);
    if ("error" in r) throw new Error(r.error);
    const wrong = r.rawCode === "11111111" ? "22222222" : "11111111";
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push(((await auth.completeLogin(r.challengeId, wrong)) as { error: string }).error);
    expect(answers).toEqual(["not_found", "not_found", "not_found", "not_found", "precondition_failed"]);
    expect(await auth.completeLogin(r.challengeId, r.rawCode)).toHaveProperty("error", "precondition_failed");
    expect(await auth.completeLogin(r.challengeId, "111111")).toHaveProperty("error", "precondition_failed");
  });

  it.each([["8", 8], ["6", 6], [undefined, 6], ["7", 6]])("follows SIGN_IN_CODE_LENGTH=%s, and the answer says it", async (setting, length) => {
    Object.assign(world.env, { SIGN_IN_CODE_LENGTH: setting });
    const { delivery, challengeId } = (await world.send("POST", "/v1/auth/login/start", { body: { email: EMAIL } })).body.data;
    expect(delivery.codeLength).toBe(length);
    expect(delivery.code).toHaveLength(length);
    const complete = (code: string) => world.send("POST", "/v1/auth/login/complete", { body: { challengeId, code } });
    const short = await complete(length === 8 ? delivery.code.slice(0, 6) : `${delivery.code}00`);
    expect([short.status, short.body.error.code]).toEqual([422, "wrong_code_length"]);
    for (const bad of ["1234567", "123456789", "12345", "1234567a"]) expect((await complete(bad)).body.error.code).toBe("validation_failed");
    expect((await complete(delivery.code)).status).toBe(200);
  });
});

describe("the codes one address is sent", () => {
  it("stop at the hour's limit, say when there is room, and go on then", async () => {
    await sent();
    clock += 10 * MINUTE;
    for (let i = 1; i < CODES_PER_ADDRESS.hour; i++) await sent();
    clock += 5 * MINUTE;
    expect(await start()).toEqual({ error: "too_many_codes", message: "Codes were sent to this email recently. You can ask for another in 45 minutes.", retryAfterSeconds: 45 * 60 });
    expect(refusals()).toEqual(["too_many_codes_for_address"]);
    // Rounded up to five minutes, whenever in them the code was asked for.
    clock += 41 * MINUTE + 7000;
    expect(wait(await start())).toEqual(["too_many_codes", 300]);
    clock += 4 * MINUTE - 8000;
    expect(wait(await start())).toEqual(["too_many_codes", 300]);
    clock += 1000;
    expect(wait(await start())).toBe("sent");
    // The nine others are still inside the hour.
    expect(wait(await start())).toEqual(["too_many_codes", 10 * 60]);
  });

  it("stop at the day's limit", async () => {
    const first = clock;
    for (let i = 0; i < CODES_PER_ADDRESS.day; i++) {
      await sent();
      clock += 10 * MINUTE;
    }
    expect(wait(await start())).toEqual(["too_many_codes", (first + 24 * HOUR - clock) / 1000]);
    expect(await start()).toHaveProperty("message", expect.stringMatching(/in 20 hours\.$/));
    clock = first + 24 * HOUR;
    expect(wait(await start())).toBe("sent");
  });

  it("are no more when asked for together", async () => {
    const answers = await Promise.all(Array.from({ length: 40 }, () => start()));
    expect(answers.filter((r) => !("error" in r))).toHaveLength(CODES_PER_ADDRESS.hour);
    expect(count()).toBe(CODES_PER_ADDRESS.hour);
  });

  it("go on working once no more are sent", async () => {
    const codes = [];
    for (let i = 0; i < CODES_PER_ADDRESS.hour; i++) codes.push(await sent());
    expect(wait(await start())).toEqual(["too_many_codes", 3600]);
    for (const r of [codes[0]!, codes.at(-1)!]) expect(await service().completeLogin(r.challengeId, r.rawCode)).toHaveProperty("token");
  });

  it("leave other addresses alone, however this one is written", async () => {
    for (let i = 0; i < CODES_PER_ADDRESS.hour; i++) await sent(i % 2 ? EMAIL : " KIM@Example.com ");
    expect(wait(await start())).toEqual(["too_many_codes", 3600]);
    expect(wait(await start("lee@example.com"))).toBe("sent");
  });

  it("can't all be used up by one network", async () => {
    const half = CODES_PER_ADDRESS_FROM_ONE_NETWORK;
    expect([half.hour * 2, half.day * 2]).toEqual([CODES_PER_ADDRESS.hour, CODES_PER_ADDRESS.day]);
    const answers = await Promise.all(Array.from({ length: 20 }, () => start(EMAIL, HERE)));
    expect(answers.filter((r) => !("error" in r))).toHaveLength(half.hour);
    expect(wait(await start(EMAIL, "198.51.100.7"))).toBe("sent");
    for (let day = 0; day < 23; day++) {
      clock += HOUR;
      await start(EMAIL, HERE);
    }
    expect(count(`client_network = '${HERE}'`)).toBe(half.day);
    expect(wait(await start(EMAIL, "198.51.100.7"))).toBe("sent");
  });
});

describe("the codes one network asks for", () => {
  it("stop at the hour's limit, over all addresses and together", async () => {
    const answers = await Promise.all(Array.from({ length: CODES_PER_NETWORK.hour + 20 }, (_, i) => start(`p${i}@example.com`, HERE)));
    expect(answers.filter((r) => !("error" in r))).toHaveLength(CODES_PER_NETWORK.hour);
    expect(await start("new@example.com", HERE)).toEqual({ error: "too_many_codes", message: "Many codes were asked for from your network recently. You can ask for another in 60 minutes.", retryAfterSeconds: 3600 });
    expect(refusals()).toEqual(Array(21).fill("too_many_codes_from_network"));
    expect(wait(await start("new@example.com", "2001:db8:1:2::/64"))).toBe("sent");
    clock += HOUR;
    expect(wait(await start("new@example.com", HERE))).toBe("sent");
  });

  it("stop at the day's limit", async () => {
    for (let hour = 0; hour < 6; hour++) {
      await Promise.all(Array.from({ length: CODES_PER_NETWORK.hour }, (_, i) => start(`h${hour}p${i}@example.com`, HERE)));
      clock += HOUR;
    }
    expect(count()).toBe(CODES_PER_NETWORK.day);
    expect(wait(await start("new@example.com", HERE))).toEqual(["too_many_codes", 18 * 3600]);
  });

  it("make no account once it is reached, for any address", async () => {
    for (let i = 0; i < CODES_PER_NETWORK.hour; i++) await sent(`p${i}@example.com`, HERE);
    const people = () => Number(world.rows(`SELECT COUNT(*) AS n FROM identity_users`)[0]!.n);
    const before = people();
    const known = await start("p1@example.com", HERE);
    expect(known).toHaveProperty("error", "too_many_codes");
    expect(await start("stranger@example.com", HERE)).toEqual(known);
    expect(people()).toBe(before);
    expect(world.rows(`SELECT DISTINCT user_id FROM identity_security_events WHERE event_type = 'login.challenge.refused'`)).toEqual([{ user_id: null }]);
  });

  it("don't count once used, so people who sign in don't use it up for each other", async () => {
    for (let i = 0; i < CODES_PER_NETWORK.hour + 10; i++) {
      const r = await sent(`p${i}@example.com`, HERE);
      expect(await service(HERE).completeLogin(r.challengeId, r.rawCode)).toHaveProperty("token");
    }
    // One address's own limits count every code.
    for (let i = 0; i < CODES_PER_ADDRESS_FROM_ONE_NETWORK.hour; i++) {
      const r = await sent(EMAIL, HERE);
      await service(HERE).completeLogin(r.challengeId, r.rawCode);
    }
    expect(wait(await start(EMAIL, HERE))).toEqual(["too_many_codes", 3600]);
  });

  it("are not counted together where the network isn't known", async () => {
    for (let i = 0; i <= CODES_PER_NETWORK.hour; i++) await sent(`p${i}@example.com`);
  });
});

describe("over the API", () => {
  it.each(["<kim@example.com>", "kim@example.com.", "kim@example.com,", "a@b.c;kim@example.com", '"kim"@example.com', "kim@example"])("takes no other spelling of a mailbox: %s", async (email) => {
    expect((await world.send("POST", "/v1/auth/login/start", { body: { email } })).status).toBe(422);
  });

  it.each(["kim+keeper@example.com", "o'neil@mail.example.co.uk", "zoë@exämple.com"])("takes %s", async (email) => {
    expect((await world.send("POST", "/v1/auth/login/start", { body: { email } })).status).toBe(200);
  });

  it("answers the same for an address with an account and one without", async () => {
    await sent("known@example.com");
    const person = world.rows(`SELECT id FROM identity_users WHERE email_lower = 'known@example.com'`)[0]!.id;
    world.rows(`DELETE FROM identity_login_challenges WHERE user_id = ?`, person);
    const ask = async (email: string) => {
      const answers = [];
      for (let i = 0; i <= CODES_PER_ADDRESS.hour; i++) {
        const { status, body, headers } = await world.send("POST", "/v1/auth/login/start", { body: { email } });
        answers.push([status, Object.keys(body.data ?? body.error).sort(), body.error?.code, body.error?.message, headers.has("retry-after")]);
      }
      return answers;
    };
    const known = await ask("known@example.com");
    expect(known).toEqual(await ask("nobody@example.com"));
    expect(known.at(-1)).toEqual([429, ["code", "details", "message", "requestId"], "too_many_codes", expect.stringContaining("60 minutes"), true]);
  });

  it("counts the network the edge saw, not one the client names", async () => {
    const edge = await createScimWorld();
    try {
      const ask = (i: number, ip: string) => {
        __resetRateLimitMemoryForTest();
        return edge.call("POST", "/v1/auth/login/start", null, { email: `p${i}@example.com` }, { "CF-Connecting-IP": ip, [CLIENT_NETWORK_HEADER]: `spoof-${i}` });
      };
      for (let i = 0; i < CODES_PER_NETWORK.hour; i++) expect((await ask(i, `2001:db8:1:2::${i + 1}`)).status).toBe(200);
      expect((await ask(99, "2001:db8:1:2:ffff::1")).body.error.code).toBe("too_many_codes");
      expect((await ask(99, "2001:db8:1:3::1")).status).toBe(200);
      expect(edge.rows(`SELECT DISTINCT client_network AS n FROM identity_login_challenges WHERE client_network IS NOT NULL ORDER BY n`)).toEqual([{ n: "2001:db8:1:2::/64" }, { n: "2001:db8:1:3::/64" }]);
    } finally {
      edge.close();
    }
  });
});

describe("a request the edge sees no address of", () => {
  it("counts with the others like it, and is logged", async () => {
    const edge = await createScimWorld();
    const { warn } = console;
    const warnings: string[] = [];
    console.warn = (line: string) => warnings.push(line);
    try {
      const ask = (headers: Record<string, string>) => edge.call("POST", "/v1/auth/login/start", null, { email: EMAIL }, headers);
      await ask({ "CF-Connecting-IP": HERE });
      const logged = () => warnings.filter((line) => line.includes("auth.login_start.no_client_address"));
      expect(logged()).toEqual([]);
      await ask({ [CLIENT_NETWORK_HEADER]: "192.0.2.9" });
      expect(logged()).toHaveLength(1);
      expect(logged()[0]).not.toContain(EMAIL);
      expect(edge.rows(`SELECT client_network AS n FROM identity_login_challenges WHERE client_network IS NOT NULL ORDER BY n`)).toEqual([{ n: HERE }, { n: "unknown" }]);
    } finally {
      console.warn = warn;
      edge.close();
    }
  });
});

describe("the networks kept for the limits", () => {
  const networks = () => world.rows(`SELECT client_network AS n FROM identity_login_challenges ORDER BY created_at`).map((r) => r.n);
  beforeEach(async () => {
    clock = Date.now() - 24 * HOUR - 30_000;
    await sent("old@example.com", "192.0.2.1");
    clock += MINUTE;
    await sent("new@example.com", "192.0.2.2");
    clock += 24 * HOUR - 30_000;
  });

  it("are forgotten after a day, and the codes' rows stay", async () => {
    expect(await clearOldCodeNetworks(world.env, new Date(clock))).toBe(true);
    expect(networks()).toEqual([null, "192.0.2.2"]);
  });

  it("are forgotten by the daily run, which fails when it can't", async () => {
    const { error, log } = console;
    const errors: string[] = [];
    Object.assign(console, { error: (line: string) => errors.push(line), log: () => {} });
    try {
      const run = (env: unknown) => worker.scheduled({} as never, env as never, {} as never);
      const db = world.env.PLATFORM_DB as unknown as { prepare(sql: string): unknown };
      const broken = { prepare: (sql: string) => { if (sql.includes("SET client_network")) throw new Error("D1 is down"); return db.prepare(sql); } };
      await expect(run({ ...world.env, PLATFORM_DB: broken })).rejects.toThrow("networks");
      expect(errors).toEqual([JSON.stringify({ level: "error", msg: "identity.code_networks_not_cleared" })]);
      expect(networks()).toEqual(["192.0.2.1", "192.0.2.2"]);
      await run(world.env);
      expect(networks()).toEqual([null, "192.0.2.2"]);
    } finally {
      Object.assign(console, { error, log });
    }
  });
});
