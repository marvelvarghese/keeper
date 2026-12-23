/// <reference types="@cloudflare/workers-types" />
// An email sign-in code stops working when it expires. The check lives in the
// UPDATE that spends the code, so it is tested on the real router and SQLite;
// the fake repository the other suites use is held to the same answers.

import { createSqlExecutor } from "@saas/db/d1";
import { createIdentityRepository, type IdentityRepository } from "@saas/db/identity";
import { hashSha256 } from "../../../apps/identity-worker/src/crypto";
import { parseChallengePublicId } from "../../../apps/identity-worker/src/ids";
import { createFakeRepository } from "./helpers/fake-repository";
import { createScimWorld, EMAIL, type ScimWorld } from "./helpers/scim-world";
import { BUILDER } from "./helpers/sso-world";

const PAST = "2026-01-01T00:00:00.000Z";
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");

describe("an email sign-in code through the real route", () => {
  let world: ScimWorld;
  beforeEach(async () => {
    world = await createScimWorld();
  });
  afterEach(() => world.close());

  async function start(): Promise<{ challengeId: string; uuid: string; code: string }> {
    const { body } = await world.send("POST", "/v1/auth/login/start", { body: { email: EMAIL[BUILDER] } });
    const { challengeId, delivery } = body.data;
    return { challengeId, uuid: parseChallengePublicId(challengeId)!, code: delivery.code };
  }
  const complete = (challengeId: string, code: string) => world.send("POST", "/v1/auth/login/complete", { body: { challengeId, code } });
  const expire = (uuid: string) => world.rows(`UPDATE identity_login_challenges SET expires_at = ? WHERE id = ?`, PAST, uuid);
  const consumedAt = (uuid: string) => world.rows(`SELECT consumed_at FROM identity_login_challenges WHERE id = ?`, uuid)[0]!["consumed_at"];
  const sessions = () => world.rows(`SELECT id FROM identity_sessions`).length;
  const failures = () => world.rows(`SELECT outcome FROM identity_security_events WHERE event_type = 'login.complete.failed'`).map((r) => r["outcome"]);

  it("signs in once with a code that is still good", async () => {
    const { challengeId, uuid, code } = await start();
    const first = await complete(challengeId, code);
    expect(first.status).toBe(200);
    expect(first.body.data.token).toEqual(expect.any(String));
    expect(consumedAt(uuid)).not.toBeNull();

    const second = await complete(challengeId, code);
    expect(second.status).toBe(422);
    expect(second.body.error.message).toBe("Challenge has already been used");
  });

  it("refuses an expired code, and says so", async () => {
    const { challengeId, uuid, code } = await start();
    expire(uuid);
    const before = sessions();

    const answer = await complete(challengeId, code);
    expect(answer.status).toBe(422);
    expect(answer.body.error.message).toBe("Challenge has expired");
    expect(sessions()).toBe(before);
    expect(consumedAt(uuid)).toBeNull();
    expect(failures()).toEqual(["expired_challenge"]);
  });

  it("answers a wrong code the same whether or not the challenge has expired or exists", async () => {
    const { challengeId, uuid, code } = await start();
    const answers = [await complete(challengeId, wrong(code))];
    expire(uuid);
    answers.push(await complete(challengeId, wrong(code)));
    answers.push(await complete(`chl_${"0".repeat(32)}`, code));

    for (const answer of answers) {
      expect(answer.status).toBe(422);
      expect(answer.body.error.message).toBe("Challenge has already been used");
    }
  });
});

describe.each(["real", "fake"])("consumeLoginChallenge in the %s repository", (kind) => {
  const EXPIRES = new Date("2026-06-01T10:10:00.000Z");
  const at = (ms: number) => new Date(EXPIRES.getTime() + ms);
  const ID = "00000000-0000-4000-8000-000000000001";
  let world: ScimWorld | null = null;
  let repo: IdentityRepository;
  let hash: string;

  beforeEach(async () => {
    world = kind === "real" ? await createScimWorld() : null;
    repo = world ? createIdentityRepository(createSqlExecutor(world.env.PLATFORM_DB!)) : createFakeRepository();
    hash = await hashSha256("123456");
    const user = await repo.createUser({ id: "00000000-0000-4000-8000-0000000000aa", email: "new@example.com", emailLower: "new@example.com", createdAt: at(-600_000) } as Parameters<IdentityRepository["createUser"]>[0]);
    if (!user.ok) throw new Error("user");
    const made = await repo.createLoginChallenge({ id: ID, userId: user.value.id, method: "email_code", codeHash: hash, expiresAt: EXPIRES, createdAt: at(-600_000) });
    if (!made.ok) throw new Error("challenge");
  });
  afterEach(() => world?.close());

  const refused = (error: string) => ({ ok: false, error: { kind: error } });

  it("takes the code until the moment it expires", async () => {
    expect(await repo.consumeLoginChallenge(ID, hash, at(0))).toEqual(refused("expired"));
    expect((await repo.consumeLoginChallenge(ID, hash, at(-1))).ok).toBe(true);
  });

  it("says a spent code is spent, even after it expires", async () => {
    await repo.consumeLoginChallenge(ID, hash, at(-1));
    expect(await repo.consumeLoginChallenge(ID, hash, at(-1))).toEqual(refused("already_consumed"));
    expect(await repo.consumeLoginChallenge(ID, hash, at(1))).toEqual(refused("already_consumed"));
  });

  it("tells a wrong code or an unknown challenge nothing about expiry", async () => {
    expect(await repo.consumeLoginChallenge(ID, "wrong", at(-1))).toEqual(refused("already_consumed"));
    expect(await repo.consumeLoginChallenge(ID, "wrong", at(1))).toEqual(refused("already_consumed"));
    expect(await repo.consumeLoginChallenge("00000000-0000-4000-8000-000000000002", hash, at(1))).toEqual(refused("already_consumed"));
  });
});
