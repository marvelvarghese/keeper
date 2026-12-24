// keeper-followup KX-7: what the Zapier app does with the public API. Pages,
// databases and rows are pages-worker's real router on a real SQLite, asked as
// an API key; whose key it is, and meetings, are other Workers' and stood in for.

import {
  KeeperProblem, PROD, ROW_SETTLES_MS, addRow, authorize, createPage, getDatabase, inputFields, listPlaces, listTeamspaces, meetingNotes, newRows, notesReady, outputFields,
  type HttpRequest, type HttpResponse, type Keeper, type Workspace,
} from "@zapier-app/index";
import { AGENT, BUILDER, ORG_A, ORG_A_PUBLIC, OWNER, READ_KEY, createWorld, type Actor, type World } from "../../pages-worker/src/harness";

const HERE: Workspace = { id: ORG_A_PUBLIC, name: "Acme", slug: "acme" };
const answer = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse => ({ status, header: (name) => headers[name] ?? null, text: typeof body === "string" ? body : JSON.stringify(body) });

let world: World;
let sent: HttpRequest[];
/** Answers before the server does; null leaves it to the server. */
let first: (request: HttpRequest) => HttpResponse | null;
beforeEach(() => {
  world = createWorld();
  sent = [];
  first = () => null;
});
afterEach(() => world.close());

function keeperAs(actor: Actor): Keeper {
  return {
    key: "the-key",
    places: PROD,
    wait: async () => undefined,
    send: async (request) => {
      sent.push(request);
      const early = first(request);
      if (early) return early;
      const path = request.url.replace(`${PROD.api}/v1/organizations/${ORG_A_PUBLIC}`, "");
      const res = await world.call(request.method, path, { actor, ...(request.body ? { rawBody: request.body } : {}) });
      return answer(res.status, res.body);
    },
  };
}
const reads = () => keeperAs(READ_KEY);
const writes = () => keeperAs(AGENT);
async function ok(method: string, path: string, body?: unknown, actor: Actor = OWNER) {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  expect(res.status).toBeLessThan(300);
  return res.body.data;
}
const problem = async (work: Promise<unknown>): Promise<KeeperProblem> => {
  const caught = await work.then(() => null, (err: unknown) => err);
  expect(caught).toBeInstanceOf(KeeperProblem);
  return caught as KeeperProblem;
};
const later = (ms = 2 * ROW_SETTLES_MS) => ({ now: new Date(Date.now() + ms) });
const DAY = 86_400_000;

/** A database with a column of every kind a Zap can write, and one it cannot. */
async function leads(): Promise<{ id: string; prop: Record<string, string> }> {
  const id = (await ok("POST", "/pages", { kind: "database", title: "Leads" })).page.id as string;
  const prop: Record<string, string> = {};
  for (const [name, type, config] of [
    ["Note", "text"], ["Amount", "number"], ["Source", "select", { options: [{ name: "Web" }, { name: "Fair" }] }],
    ["Tags", "multi_select", { options: [{ name: "Hot" }, { name: "New" }, { name: "Sales, EU" }] }], ["Due", "date"], ["Paid", "checkbox"], ["Site", "url"], ["Mail", "email"], ["Phone", "phone"], ["Owner", "person"],
  ] as const) {
    prop[name] = (await ok("POST", `/databases/${id}/properties`, { name, type, ...(config ? { config } : {}) })).property.id;
  }
  return { id, prop };
}
const addAs = (db: string, title: string, values = {}) => ok("POST", `/databases/${db}/rows`, { title, values }).then((d) => d.page.id as string);
const age = (page: string, ms: number) => {
  const at = new Date(Date.now() - ms).toISOString();
  const hex = page.slice(3);
  world.database.db.prepare(`UPDATE kp_pages SET created_at = ? WHERE id = ?`).run(at, [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-"));
};

describe("connecting an account", () => {
  const who = (actor: unknown) => (r: HttpRequest) =>
    r.url.endsWith("/v1/auth/resolve") ? answer(200, { data: { actor } }) : r.url.endsWith(`/v1/organizations/${ORG_A_PUBLIC}`) ? answer(200, { data: { organization: { name: "Acme", slug: "acme" } } }) : null;

  it("takes a key alone, and finds its workspace", async () => {
    first = who({ actorType: "service_principal", orgId: ORG_A });
    expect(await authorize(reads())).toEqual(HERE);
    expect(sent.map((r) => r.headers.authorization)).toEqual(["Bearer the-key", "Bearer the-key"]);
  });

  it("says what is wrong with anything else", async () => {
    first = who({ actorType: "user" });
    expect((await problem(authorize(reads()))).message).toContain("not an API key");
    first = () => answer(401, { error: { code: "unauthenticated", message: "x" } });
    expect((await problem(authorize(reads()))).kind).toBe("sign_in");
  });
});

describe("New row in a database", () => {
  it("answers with the columns by their ids, options by their names, and a link", async () => {
    const { id, prop } = await leads();
    const database = await getDatabase(reads(), HERE, id);
    const web = database.properties.find((p) => p.name === "Source")!.config!.options![0]!.id;
    const row = await addAs(id, "Ada", { [prop.Note!]: "Called", [prop.Amount!]: 5, [prop.Source!]: web, [prop.Due!]: { start: "2026-12-24", end: "2026-12-26" }, [prop.Paid!]: true });
    const [got] = await newRows(reads(), HERE, id, later());
    expect(got).toMatchObject({
      id: row, title: "Ada", link: `${PROD.app}/w/acme/p/${row}`,
      [prop.Note!]: "Called", [prop.Amount!]: 5, [prop.Source!]: "Web", [prop.Tags!]: [], [prop.Due!]: "2026-12-24", [`${prop.Due!}_end`]: "2026-12-26", [prop.Paid!]: true, [prop.Site!]: null,
    });
    expect(got).not.toHaveProperty(prop.Owner!);
    const labels = Object.fromEntries(outputFields(database).map((f) => [f.key, f.label]));
    expect([labels[prop.Source!], labels[`${prop.Due!}_end`], labels[prop.Owner!]]).toEqual(["Source", "Due (end)", undefined]);
  });

  it("waits a minute for a row somebody is still writing", async () => {
    const { id } = await leads();
    await addAs(id, "");
    expect(await newRows(reads(), HERE, id, later(ROW_SETTLES_MS / 2))).toEqual([]);
    expect(await newRows(reads(), HERE, id, later())).toHaveLength(1);
  });

  it("tells of each row made in the same instant, and none twice", async () => {
    const { id } = await leads();
    const made = [await addAs(id, "a"), await addAs(id, "b"), await addAs(id, "c")];
    made.forEach((row) => age(row, 5 * ROW_SETTLES_MS));
    const got = (await newRows(reads(), HERE, id)).map((r) => r.id);
    expect(got.sort()).toEqual(made.sort());
  });

  it("does not take a row back from the trash for a new one", async () => {
    const { id } = await leads();
    const row = await addAs(id, "Ada");
    const before = await newRows(reads(), HERE, id, later());
    await ok("DELETE", `/pages/${row}`);
    expect(await newRows(reads(), HERE, id, later())).toEqual([]);
    await ok("POST", `/pages/${row}/restore`);
    expect((await newRows(reads(), HERE, id, later())).map((r) => [r.id, r.created_at])).toEqual(before.map((r) => [r.id, r.created_at]));
  });

  it("never tells of an old row that a deletion brought into the list, and shows old ones as examples", async () => {
    const { id } = await leads();
    const old = await addAs(id, "old");
    const recent = await addAs(id, "recent");
    age(old, 5 * DAY);
    age(recent, DAY);
    expect((await newRows(reads(), HERE, id)).map((r) => r.id)).toEqual([recent]);
    await ok("DELETE", `/pages/${recent}`);
    expect(await newRows(reads(), HERE, id)).toEqual([]);
    expect((await newRows(reads(), HERE, id, { examples: true })).map((r) => r.id)).toEqual([old]);
  });

  it("reads on past one page while the rows are recent, newest first, and stops at older ones", async () => {
    const page = (from: number, daysAgo: number, next: string | null) =>
      answer(200, { data: { rows: Array.from({ length: 100 }, (_, i) => ({ id: `pg_${from + i}`, title: "r", createdAt: new Date(Date.now() - daysAgo * 86_400_000 - 120_000).toISOString(), values: {} })), nextCursor: next } });
    const { id } = await leads();
    // The second page starts with a row of the first: one was added meanwhile.
    const list = [page(0, 0, "c1"), page(99, 1, "c2"), page(199, 5, "c3"), page(299, 6, null)];
    let read = 0;
    first = (r) => (r.url.endsWith("/query") ? list[read++]! : null);
    const got = await newRows(reads(), HERE, id);
    // The third page is read, and its rows are too old.
    expect([read, got.length, new Set(got.map((r) => r.id)).size]).toEqual([3, 199, 199]);
    expect(got[0]!.id).toBe("pg_0");
  });

  it("shows only what the key may open", async () => {
    const { id } = await leads();
    await addAs(id, "Ada");
    await ok("PUT", `/pages/${id}/restriction`);
    expect((await problem(newRows(reads(), HERE, id, later()))).message).toContain("may not open");
  });
});

describe("Add row", () => {
  it("offers the columns a value can be written to", async () => {
    const { id, prop } = await leads();
    const fields = inputFields(await getDatabase(writes(), HERE, id));
    expect(fields[0]).toMatchObject({ key: "title", label: "Name" });
    expect(fields.map((f) => f.key)).not.toContain(prop.Owner);
    expect(Object.values(fields.find((f) => f.key === prop.Source)!.choices!)).toEqual(["Web", "Fair"]);
    expect(fields.find((f) => f.key === prop.Tags)).toMatchObject({ list: true });
  });

  it("writes every kind of value, options by name too", async () => {
    const { id, prop } = await leads();
    const made = await addRow(writes(), HERE, id, {
      title: "Ada", [prop.Note!]: "Called", [prop.Amount!]: " 12.5 ", [prop.Source!]: "web", [prop.Tags!]: "Hot, New", [prop.Due!]: "2026-12-24", [prop.Paid!]: "yes", [prop.Site!]: "https://a.example", [prop.Mail!]: "a@a.example", [prop.Phone!]: "",
    });
    const [row] = await newRows(reads(), HERE, id, later());
    expect(row).toMatchObject({ id: made.id, title: "Ada", [prop.Note!]: "Called", [prop.Amount!]: 12.5, [prop.Source!]: "Web", [prop.Tags!]: ["Hot", "New"], [prop.Due!]: "2026-12-24", [prop.Paid!]: true, [prop.Site!]: "https://a.example", [prop.Mail!]: "a@a.example", [prop.Phone!]: null });
    expect(made).toMatchObject({ [prop.Source!]: "Web", link: `${PROD.app}/w/acme/p/${made.id}` });
  });

  it.each([
    ["Amount", "a lot", "must be a number"], ["Source", "Radio", "It has: Web, Fair"], ["Due", "soon", "must be a date"], ["Due", "5", "must be a date"], ["Due", "03/04/2026", "must be a date"],
    ["Due", "2026-12-24T09:00:00", "must be a date"], ["Due", "2026-02-31", "must be a date"], ["Paid", "maybe", "must be true or false"],
  ])("says what is wrong with %s, and adds nothing", async (name, value, says) => {
    const { id, prop } = await leads();
    const caught = await problem(addRow(writes(), HERE, id, { title: "x", [prop[name]!]: value }));
    expect([caught.kind, caught.message.includes(name), caught.message.includes(says)]).toEqual(["refused", true, true]);
    expect(await newRows(reads(), HERE, id, later())).toEqual([]);
  });

  it("takes a time with its offset, blank for nothing, no and 0 as they are, and an option with a comma in it", async () => {
    const { id, prop } = await leads();
    const add = async (values: Record<string, unknown>) => {
      const { id: made } = await addRow(writes(), HERE, id, values);
      return (await newRows(reads(), HERE, id, later())).find((r) => r.id === made)!;
    };
    expect(await add({ [prop.Due!]: "2026-12-24T09:00:00+0530", [prop.Amount!]: 0, [prop.Paid!]: false, [prop.Tags!]: "sales, eu" })).toMatchObject({
      [prop.Due!]: "2026-12-24T03:30:00.000Z", [prop.Amount!]: 0, [prop.Paid!]: false, [prop.Tags!]: ["Sales, EU"],
    });
    expect(await add({ [prop.Due!]: " ", [prop.Amount!]: " ", [prop.Tags!]: ["Hot, New", "Sales, EU"] })).toMatchObject({
      [prop.Due!]: null, [prop.Amount!]: null, [prop.Paid!]: false, [prop.Tags!]: ["Hot", "New", "Sales, EU"],
    });
  });

  it("refuses a field whose column is gone, rather than drop it", async () => {
    const { id, prop } = await leads();
    await ok("DELETE", `/databases/${id}/properties/${prop.Note}`);
    expect((await problem(addRow(writes(), HERE, id, { title: "x", [prop.Note!]: "lost" }))).message).toContain("refresh its fields");
  });

  it("tries again after a clash with a new key, and after no answer with the same one", async () => {
    const { id } = await leads();
    const keys = () => sent.filter((r) => r.url.endsWith("/rows")).map((r) => r.headers["idempotency-key"]!);
    let n = 0;
    first = (r) => (r.url.endsWith("/rows") && n++ === 0 ? answer(409, { error: { code: "conflict", message: "Try again", details: {} } }) : null);
    await addRow(writes(), HERE, id, { title: "clash" });
    expect(new Set(keys()).size).toBe(2);
    sent = [];
    n = 0;
    first = (r) => {
      if (r.url.endsWith("/rows") && n++ === 0) throw new Error("socket hang up");
      return null;
    };
    await addRow(writes(), HERE, id, { title: "lost" });
    expect([keys().length, new Set(keys()).size]).toEqual([2, 1]);
  });

  it("gives up in the end, and does not repeat what was refused for good", async () => {
    const { id } = await leads();
    first = (r) => (r.url.endsWith("/rows") ? answer(503, "<html>") : null);
    expect((await problem(addRow(writes(), HERE, id, { title: "x" }))).kind).toBe("unavailable");
    expect(sent.filter((r) => r.url.endsWith("/rows"))).toHaveLength(4);
    sent = [];
    first = () => null;
    expect((await problem(addRow(reads(), HERE, id, { title: "x" }))).kind).toBe("refused");
    expect(sent.filter((r) => r.url.endsWith("/rows"))).toHaveLength(1);
  });
});

describe("Create page", () => {
  it("makes a page with its text, at the top or under another", async () => {
    const top = await createPage(writes(), HERE, { title: "Weekly", markdown: "# This week\n\n- Ship it" });
    const under = await createPage(writes(), HERE, { title: "Notes", markdown: "  ", parentId: top.id });
    expect(await meetingNotes(reads(), HERE, top.id)).toContain("- Ship it");
    expect((await ok("GET", `/pages/${under.id}`)).page.parentId).toBe(top.id);
    expect(top.link).toBe(`${PROD.app}/w/acme/p/${top.id}`);
  });

  it("makes one page when the first answer is lost", async () => {
    const keeper = writes();
    const { send } = keeper;
    let lost = true;
    keeper.send = async (r) => {
      const res = await send(r);
      if (lost) {
        lost = false;
        throw new Error("socket hang up");
      }
      return res;
    };
    await createPage(keeper, HERE, { title: "Once" });
    expect((await ok("GET", "/pages?q=Once")).pages).toHaveLength(1);
  });
});

describe("Create page, when its text could not be written the first time", () => {
  it("makes it under another id, since the first is taken", async () => {
    const ids = () => sent.map((r) => (JSON.parse(r.body!) as { id: string }).id);
    const taken = answer(409, { error: { code: "conflict", message: "This page id is already in use", details: {} } });
    const answers = [answer(503, "x"), taken];
    first = () => answers.shift() ?? null;
    const made = await createPage(writes(), HERE, { title: "Once more", markdown: "- a" });
    expect([ids()[0] === ids()[1], ids()[1] === ids()[2], ids()[2] === made.id]).toEqual([true, false, true]);
    expect((await ok("GET", "/pages?q=Once")).pages).toHaveLength(1);
  });
});

describe("choosing a place", () => {
  it("lists databases and pages apart, only those the key may open", async () => {
    const { id } = await leads();
    const page = (await ok("POST", "/pages", { title: "Plan" })).page.id;
    const hidden = (await ok("POST", "/pages", { title: "Secret", kind: "database" }, BUILDER)).page.id;
    await ok("PUT", `/pages/${hidden}/restriction`);
    expect(await listPlaces(reads(), HERE, "database")).toEqual({ choices: [{ id, title: "Leads" }], next: null });
    expect((await listPlaces(reads(), HERE, "page")).choices).toEqual([{ id: page, title: "Plan" }]);
  });

  it("reads on while a page of the list holds none", async () => {
    let n = 0;
    first = (r) => (r.url.includes("all=1") ? answer(200, { data: { pages: [{ id: `pg_${n}`, title: "", kind: ++n === 3 ? "database" : "page" }] }, meta: { cursor: n < 3 ? `c${n}` : null } }) : null);
    expect(await listPlaces(reads(), HERE, "database")).toEqual({ choices: [{ id: "pg_2", title: "Untitled" }], next: null });
    expect(sent.map((r) => /cursor=(\w+)/.exec(r.url)?.[1])).toEqual([undefined, "c1", "c2"]);
  });
});

describe("Meeting notes ready", () => {
  it("leaves out meetings older than 30 days, but for examples", async () => {
    first = list(meeting("a", "2026-12-24T10:00:00.000Z", new Date(Date.now() - 31 * DAY).toISOString()));
    expect(await notesReady(reads(), HERE)).toEqual([]);
    expect(await notesReady(reads(), HERE, null, { examples: true })).toHaveLength(1);
  });

  const meeting = (id: string, notesAt: string | null, createdAt = new Date().toISOString()) => ({ id, pageId: `pg_${id}`, title: `M ${id}`, startedAt: null, createdAt, notesAt });
  const list = (...meetings: unknown[]) => () => answer(200, { data: { meetings, nextCursor: null } });

  it("tells of meetings with notes, last written first, by the meeting's id", async () => {
    first = list(meeting("a", null), meeting("b", "2026-12-24T10:00:00.000Z"), meeting("c", "2026-12-24T11:00:00.000Z"));
    const got = await notesReady(reads(), HERE);
    expect(got.map((m) => m.id)).toEqual(["c", "b"]);
    expect(got[0]).toMatchObject({ title: "M c", link: `${PROD.app}/w/acme/p/pg_c`, page_id: "pg_c" });
    // Written again: the same id, so Zapier does not start the Zap a second time.
    first = list(meeting("b", "2026-12-24T12:00:00.000Z"));
    expect((await notesReady(reads(), HERE)).map((m) => m.id)).toEqual(["b"]);
  });

  it("keeps to one teamspace when one is chosen, from those the key may see", async () => {
    const make = async (name: string, access: string) => (await ok("POST", "/teamspaces", { name, access })).teamspace.id as string;
    const sales = await make("Sales", "open");
    await make("Board", "private");
    expect(await listTeamspaces(reads(), HERE)).toEqual([{ id: sales, title: "Sales" }]);
    const at = "2026-12-24T10:00:00.000Z";
    first = list({ ...meeting("a", at), page: { teamspaceId: sales } }, { ...meeting("b", at), page: { teamspaceId: null } }, meeting("c", at));
    expect((await notesReady(reads(), HERE, sales)).map((m) => m.id)).toEqual(["a"]);
    expect(await notesReady(reads(), HERE)).toHaveLength(3);
  });

  it("asks for a page's text only when it is wanted, and never for a transcript", async () => {
    first = list(meeting("a", "2026-12-24T10:00:00.000Z"));
    await notesReady(reads(), HERE);
    expect(sent.map((r) => new URL(r.url).pathname)).toEqual([`/v1/organizations/${ORG_A_PUBLIC}/meetings`]);
  });
});

describe("what goes wrong", () => {
  it("passes on how long to wait", async () => {
    first = () => answer(429, { error: { message: "x" } }, { "retry-after": "17" });
    expect(await problem(getDatabase(reads(), HERE, "pg_x"))).toMatchObject({ kind: "slow_down", retryAfterSeconds: 17 });
  });

  it("names the fields the API refused, and never shows the key", async () => {
    first = () => answer(422, { error: { code: "validation_failed", message: "Check the fields.", details: { fields: { title: ["Too long"] } } } });
    const caught = await problem(createPage(writes(), HERE, { title: "x" }));
    expect(caught.message).toBe("Check the fields. title: Too long");
    first = () => {
      throw new Error("connect failed with Bearer the-key");
    };
    expect((await problem(getDatabase(reads(), HERE, "pg_x"))).message).toBe("Keeper could not be reached.");
  });
});
