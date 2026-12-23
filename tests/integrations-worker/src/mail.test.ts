// keeper-followup KX-3: a member's own mail, to send with. The real router,
// handlers and tables; Google and Microsoft are a fake `fetch`.

import { MAIL_SEND_PATH, type SendMailRequest } from "@saas/contracts/mail";
import type { Env } from "@integrations-worker/env";
import { handleSendMail } from "@integrations-worker/handlers/mail";
import { mimeMessage } from "@integrations-worker/mail/google";
import { ADA, BEN, call, challengeOf, database, env, ORG, ORG_PUBLIC, OTHER_ORG_PUBLIC, VERIFIER, type DatabaseSync } from "./calendar-harness.js";

let db: DatabaseSync;
let e: Env;
let asked: Array<{ url: string; init: RequestInit; body: string }>;
let answers: Record<string, (body: string) => Response | Promise<Response>>;
let logged: string[];
const real = { fetch: globalThis.fetch, warn: console.warn };

const idToken = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const tokens = (more: Record<string, unknown> = {}) => Response.json({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/gmail.send", id_token: idToken({ email: "ada@gmail.example" }), ...more });
const CLIENTS = { GOOGLE_MAIL_CLIENT_ID: "mail-client", GOOGLE_MAIL_CLIENT_SECRET: "mail-secret", MICROSOFT_MAIL_CLIENT_ID: "ms-client", MICROSOFT_MAIL_CLIENT_SECRET: "ms-secret" };
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const MS_TOKEN = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const GRAPH = "https://graph.microsoft.com/v1.0/me/sendMail";

beforeEach(() => {
  const made = database();
  db = made.db;
  e = env(made.binding, CLIENTS);
  asked = [];
  logged = [];
  answers = {
    [TOKEN]: () => tokens(),
    [REVOKE]: () => new Response("{}"),
    [GMAIL]: () => Response.json({ id: "m1" }),
    [MS_TOKEN]: () => tokens({ scope: "Mail.Send openid", id_token: idToken({ preferred_username: "ada@outlook.example", email: "other@x.example" }) }),
    [GRAPH]: () => new Response(null, { status: 202 }),
  };
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    asked.push({ url: input, init, body: String(init.body) });
    return answers[input]!(String(init.body));
  }) as typeof fetch;
  console.warn = (line: string) => void logged.push(line);
});
afterEach(() => {
  globalThis.fetch = real.fetch;
  console.warn = real.warn;
  db.close();
});

const base = `/v1/organizations/${ORG_PUBLIC}/integrations/mail`;
const json = async (res: Response) => (await res.json()) as { data?: Record<string, unknown>; error?: { code: string } };
const rows = (table = "integrations_mail_accounts") => db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, string | null>>;

async function begin(provider = "google", actor = ADA) {
  const res = await call(e, "POST", `${base}/${provider}/connect`, actor, "user", { codeChallenge: await challengeOf(VERIFIER), appOrigin: "https://app.example.test" });
  expect(res.status).toBe(201);
  const url = new URL(((await res.json()) as { data: { authorizeUrl: string } }).data.authorizeUrl);
  return { url, state: url.searchParams.get("state")! };
}
const complete = (state: string, provider = "google", actor = ADA) => call(e, "POST", `${base}/${provider}/complete`, actor, "user", { code: "c", state, codeVerifier: VERIFIER });
async function connect(provider = "google", actor = ADA) {
  const { state } = await begin(provider, actor);
  const res = await complete(state, provider, actor);
  expect(res.status).toBe(200);
  asked = [];
}
const mail = (more: Partial<SendMailRequest> = {}): SendMailRequest => ({ orgId: ORG_PUBLIC, provider: "google", from: "ada@gmail.example", to: ["gina@x.example", "tom@x.example"], subject: "Tack för idag ✓", body: "Hi,\n\nWe ship on Friday — ✓\n", ...more });
async function send(body: unknown = mail(), { caller = "meetings-worker", actor = ADA, type = "user" } = {}) {
  const res = await handleSendMail(new Request(`https://i${MAIL_SEND_PATH}`, { method: "POST", headers: { "x-internal-caller": caller }, body: JSON.stringify(body) }), e, "req_1", { subjectId: actor, subjectType: type });
  return res.status === 200 ? (await json(res)).data : res.status;
}

describe("connecting", () => {
  test("asks to send and for the address, nothing else, apart from the calendar", async () => {
    const google = (await begin()).url;
    expect(google.searchParams.get("scope")).toBe("openid email https://www.googleapis.com/auth/gmail.send");
    expect(google.searchParams.get("include_granted_scopes")).toBe("false");
    expect(google.searchParams.get("client_id")).toBe("mail-client");
    expect(google.searchParams.get("redirect_uri")).toBe("https://api.example.test/ingress/mail/google/callback");
    const microsoft = (await begin("microsoft")).url;
    expect(microsoft.searchParams.get("scope")).toBe("openid email profile offline_access https://graph.microsoft.com/Mail.Send");
    expect(rows("integrations_calendar_accounts")).toEqual([]);
  });

  test("ends with the address and sealed tokens, seen by nobody else", async () => {
    await connect();
    const list = async (actor: string) => (await json(await call(e, "GET", base, actor))).data;
    expect(await list(ADA)).toMatchObject({ accounts: [{ provider: "google", status: "active", address: "ada@gmail.example" }], available: ["google", "microsoft"] });
    expect(await list(BEN)).toMatchObject({ accounts: [] });
    expect(JSON.stringify([rows(), await list(ADA)])).not.toMatch(/at-1|rt-1/);
    expect((await call(e, "GET", base, ADA, "service_principal")).status).toBe(404);
    expect((await call(e, "GET", base.replace(ORG_PUBLIC, OTHER_ORG_PUBLIC))).status).toBe(404);
    // Microsoft: the name one signs in with, not whatever `email` holds.
    await connect("microsoft");
    expect(await list(ADA)).toMatchObject({ accounts: [{ provider: "google" }, { provider: "microsoft", address: "ada@outlook.example" }] });
  });

  test("the callback stores nothing and sends the browser to the app; only the one who started it completes it, once", async () => {
    const { state } = await begin();
    const back = await call(e, "GET", `/ingress/mail/google/callback?state=${encodeURIComponent(state)}&code=c`, null);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toMatch(/^https:\/\/app\.example\.test\/mail\/connected#provider=google&state=.*&code=c$/);
    // Another provider's state, or the calendar's, is nothing here.
    expect((await call(e, "GET", `/ingress/mail/microsoft/callback?state=${encodeURIComponent(state)}&code=c`, null)).status).toBe(400);
    expect((await call(e, "GET", `/ingress/calendar/google/callback?state=${encodeURIComponent(state)}&code=c`, null)).status).toBe(400);
    expect((await complete(state, "google", BEN)).status).toBe(404);
    expect((await complete(state)).status).toBe(200);
    expect((await complete(state)).status).toBe(404);
  });

  test("without the permission to send, or an address, nothing is kept; one that was there stays", async () => {
    answers[TOKEN] = () => tokens({ scope: "openid email" });
    const refused = await complete((await begin()).state);
    expect([refused.status, (await json(refused)).error?.code]).toEqual([422, "mail_scope_missing"]);
    answers[TOKEN] = () => tokens({ id_token: idToken({ email: "a@b.example\r\nBcc: x@y.example" }) });
    expect((await json(await complete((await begin()).state))).error?.code).toBe("mail_address_unknown");
    expect(rows()).toEqual([]);
    answers[TOKEN] = () => tokens();
    await connect();
    answers[TOKEN] = () => tokens({ scope: "openid" });
    expect((await complete((await begin()).state)).status).toBe(422);
    expect(rows()).toMatchObject([{ status: "active", account_email: "ada@gmail.example" }]);
  });

  test("is offered to nobody while the clients are not set up", async () => {
    e = { ...e, GOOGLE_MAIL_CLIENT_ID: "", MICROSOFT_MAIL_CLIENT_SECRET: undefined } as unknown as Env;
    expect((await json(await call(e, "GET", base))).data).toEqual({ accounts: [], available: [] });
    expect((await call(e, "POST", `${base}/google/connect`, ADA, "user", { codeChallenge: await challengeOf(VERIFIER), appOrigin: "https://app.example.test" })).status).toBe(503);
    expect((await call(e, "GET", "/ingress/mail/google/callback?state=x", null)).status).toBe(400);
    expect(await send()).toEqual({ outcome: "not_sent", reason: "not_connected" });
    expect(asked).toEqual([]);
  });
});

describe("disconnecting", () => {
  const disconnect = async (path = `${base}/google`) => (await json(await call(e, "DELETE", path))).data;
  const calendarOf = (address: string) =>
    db.exec(`INSERT INTO integrations_calendar_accounts (id, org_id, subject_id, provider, status, account_email, refresh_token_ciphertext) VALUES ('c1', '${ORG}', '${ADA}', 'google', 'active', '${address}', 'x')`);

  test("ends the permission at Google and deletes the tokens, also after the client is taken away", async () => {
    await connect();
    e = { ...e, GOOGLE_MAIL_CLIENT_ID: "" };
    expect(await disconnect()).toEqual({ disconnected: true, revoked: true });
    expect(asked).toMatchObject([{ url: REVOKE, body: "token=rt-1" }]);
    expect(rows()).toEqual([]);
    expect(await disconnect()).toEqual({ disconnected: false, revoked: false });
  });

  test("deletes the tokens whatever Google says; Microsoft can't be asked", async () => {
    await connect();
    answers[REVOKE] = () => Promise.reject(new Error("down"));
    expect(await disconnect()).toEqual({ disconnected: true, revoked: false });
    await connect("microsoft");
    expect(await disconnect(`${base}/microsoft`)).toEqual({ disconnected: true, revoked: false });
    expect([rows(), asked]).toEqual([[], []]);
  });

  test.each([["its title", "'Ada''s work'"], ["nothing", "NULL"]])("a calendar known by %s is still the member's, and neither ends the other", async (_name, address) => {
    e = { ...e, GOOGLE_MAIL_CLIENT_ID: "client-other.apps.googleusercontent.com" }; // the calendar's project, by its number
    const calendar = () => db.exec(`INSERT INTO integrations_calendar_accounts (id, org_id, subject_id, provider, status, account_email, refresh_token_ciphertext) VALUES ('c1', '${ORG}', '${ADA}', 'google', 'active', ${address}, 'x')`);
    await connect();
    calendar();
    await call(e, "DELETE", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/google`);
    calendar();
    expect(await disconnect()).toEqual({ disconnected: true, revoked: false });
    expect(asked).toEqual([]);
  });

  test("another account in its place ends the old one's permission; the same one again does not", async () => {
    await connect();
    const again = async () => expect((await complete((await begin()).state)).status).toBe(200);
    await again();
    expect(asked.map((a) => a.url)).toEqual([TOKEN]);
    answers[TOKEN] = () => tokens({ refresh_token: "rt-2", id_token: idToken({ email: "new@gmail.example" }) });
    await again();
    expect(asked.filter((a) => a.url === REVOKE).map((a) => a.body)).toEqual(["token=rt-1"]);
    expect(rows()).toMatchObject([{ status: "active", account_email: "new@gmail.example" }]);
  });

  test("where the calendar uses the same client and account, neither ends the other", async () => {
    e = { ...e, GOOGLE_MAIL_CLIENT_ID: e.GOOGLE_CALENDAR_CLIENT_ID! };
    await connect();
    calendarOf("ada@gmail.example");
    await call(e, "DELETE", `/v1/organizations/${ORG_PUBLIC}/integrations/calendar/google`);
    expect(asked).toEqual([]);
    calendarOf("ada@gmail.example");
    expect(await disconnect()).toEqual({ disconnected: true, revoked: false });
    expect(rows("integrations_calendar_accounts")).toHaveLength(1);
    // With a client of its own it does not matter.
    e = { ...e, GOOGLE_MAIL_CLIENT_ID: "mail-client" };
    await connect();
    expect(await disconnect()).toEqual({ disconnected: true, revoked: true });
  });
});

describe("sending", () => {
  test("one message, as the member wrote it, in Gmail", async () => {
    await connect();
    expect(await send()).toEqual({ outcome: "sent" });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe(GMAIL);
    expect(new Headers(asked[0]!.init.headers).get("authorization")).toBe("Bearer at-1");
    const mime = Buffer.from((JSON.parse(asked[0]!.body) as { raw: string }).raw, "base64url").toString();
    const [head, body] = mime.split("\r\n\r\n") as [string, string];
    expect(head).toContain("From: ada@gmail.example\r\nTo: gina@x.example,\r\n tom@x.example\r\nSubject: =?UTF-8?B?");
    expect(Buffer.from(/=\?UTF-8\?B\?(.*?)\?=/.exec(head)![1]!, "base64").toString()).toBe("Tack för idag ✓");
    expect(Buffer.from(body, "base64").toString()).toBe("Hi,\r\n\r\nWe ship on Friday — ✓\r\n");
  });

  test("and in Outlook, kept in Sent", async () => {
    await connect("microsoft");
    expect(await send(mail({ provider: "microsoft", from: "ada@outlook.example" }))).toEqual({ outcome: "sent" });
    expect(JSON.parse(asked[0]!.body)).toEqual({
      message: { from: { emailAddress: { address: "ada@outlook.example" } }, subject: "Tack för idag ✓", body: { contentType: "Text", content: mail().body }, toRecipients: [{ emailAddress: { address: "gina@x.example" } }, { emailAddress: { address: "tom@x.example" } }] },
      saveToSentItems: true,
    });
  });

  test("a subject can't end its header, and a long one is folded", () => {
    const mime = mimeMessage({ from: "a@b.example", to: ["c@d.example"], subject: `x\r\nBcc: evil@x.example ${"å".repeat(100)}`, body: "x" });
    const head = mime.split("\r\n\r\n")[0]!;
    expect(head).not.toMatch(/Bcc|evil/);
    expect(mimeMessage({ from: "a@b.example", to: ["c@d.example"], subject: "", body: "x" })).toContain("\r\nSubject: \r\n");
    for (const line of head.split("\r\n")) expect(line.length).toBeLessThanOrEqual(78 + "Subject: ".length);
  });

  test("only for meetings-worker, a person of the workspace, from the address they saw", async () => {
    await connect();
    for (const caller of ["", "api-edge", "pages-worker"]) expect(await send(mail(), { caller })).toBe(404);
    expect(await send(mail(), { type: "service_principal" })).toMatchObject({ outcome: "not_sent" });
    expect(await send(mail(), { actor: BEN })).toEqual({ outcome: "not_sent", reason: "not_connected" });
    expect(await send(mail({ orgId: OTHER_ORG_PUBLIC }))).toMatchObject({ outcome: "not_sent" });
    expect(await send(mail({ from: "old@gmail.example" }))).toEqual({ outcome: "not_sent", reason: "account_changed" });
    for (const bad of [{ to: [] }, { to: ["a@b.example\r\nBcc: c@d.example"] }, { to: ["å@b.example"] }, { body: " " }, { provider: "yahoo" }, { to: Array.from({ length: 51 }, (_, i) => `a${i}@b.example`) }]) {
      expect(await send({ ...mail(), ...bad })).toEqual({ outcome: "not_sent", reason: "refused" });
    }
    expect(asked).toEqual([]);
  });

  test("an expired token is renewed once, and only then is it sent again", async () => {
    await connect();
    let tries = 0;
    answers[GMAIL] = () => (++tries === 1 ? new Response("", { status: 401 }) : Response.json({}));
    answers[TOKEN] = () => tokens({ access_token: "at-2", refresh_token: undefined });
    expect(await send()).toEqual({ outcome: "sent" });
    expect(asked.map((a) => a.url)).toEqual([GMAIL, TOKEN, GMAIL]);
    answers[GMAIL] = () => new Response("", { status: 401 });
    expect(await send()).toEqual({ outcome: "not_sent", reason: "reconnect" });
  });

  test("a permission taken back is said, without asking to send", async () => {
    await connect();
    db.exec("UPDATE integrations_mail_accounts SET access_expires_at = '2020-01-01T00:00:00Z'");
    answers[TOKEN] = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    expect(await send()).toEqual({ outcome: "not_sent", reason: "reconnect" });
    answers[TOKEN] = () => new Response("", { status: 503 });
    expect(await send()).toEqual({ outcome: "not_sent", reason: "unavailable" });
    expect(asked.every((a) => a.url === TOKEN)).toBe(true);
  });

  test.each<[string, () => Response | Promise<Response>, unknown]>([
    ["no answer", () => Promise.reject(new Error("timeout")), { outcome: "unknown" }],
    ["its own trouble", () => new Response("", { status: 503 }), { outcome: "unknown" }],
    ["a redirect", () => new Response(null, { status: 302 }), { outcome: "unknown" }],
    ["too many", () => new Response("", { status: 429 }), { outcome: "not_sent", reason: "limit" }],
    ["the day's limit", () => Response.json({ error: { errors: [{ reason: "dailyLimitExceeded" }] } }, { status: 403 }), { outcome: "not_sent", reason: "limit" }],
    ["not allowed", () => Response.json({ error: { errors: [{ reason: "insufficientPermissions" }] } }, { status: 403 }), { outcome: "not_sent", reason: "reconnect" }],
    ["a bad message", () => Response.json({ error: { message: "gina@x.example is not" } }, { status: 400 }), { outcome: "not_sent", reason: "refused" }],
  ])("%s: asked once, and what is known is said", async (_name, given, expected) => {
    await connect();
    answers[GMAIL] = given;
    expect(await send()).toEqual(expected);
    expect(asked).toHaveLength(1);
    expect(logged.join()).not.toMatch(/gina|Friday/);
  });

  test("Microsoft's own words for the same", async () => {
    await connect("microsoft");
    const from = mail({ provider: "microsoft", from: "ada@outlook.example" });
    for (const [code, status, reason] of [["ErrorAccessDenied", 403, "reconnect"], ["ErrorExceededMessageLimit", 403, "limit"], ["ErrorInvalidRecipients", 400, "refused"]] as const) {
      answers[GRAPH] = () => Response.json({ error: { code } }, { status });
      expect(await send(from)).toEqual({ outcome: "not_sent", reason });
    }
  });
});
