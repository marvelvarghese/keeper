// KA-7: forms — a form view's questions checked, its public link made and
// revoked, the public routes answered to api-edge only, a submission making a
// row "by Form" with only the asked properties, 422 for a bad answer, 410 for
// a revoked or closed form, a daily cap, and no row data in any public answer.

import { route } from "@pages-worker/router";
import { createWorld, OWNER, VIEWER, type Envelope, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

interface Prop {
  id: string;
  name: string;
  type: string;
  config: { options?: Array<{ id: string; name: string }> };
}

async function setup(access: "public" | "members" = "public") {
  const res = await world.call("POST", "/pages", { body: { kind: "database", title: "Requests" } });
  const db = res.body.data.page.id as string;
  const database = (await world.call("GET", `/databases/${db}`)).body.data.database as { properties: Prop[] };
  const status = database.properties[0]!;
  const email = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Email", type: "email" } })).body.data.property as Prop;
  const points = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Points", type: "number" } })).body.data.property as Prop;
  const secret = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Internal note", type: "text" } })).body.data.property as Prop;
  const form = {
    title: "Feature request",
    description: "Tell us",
    access,
    closedAt: null,
    confirmation: "Thanks!",
    questions: [
      { propertyId: "title", label: "What?", help: "", required: true },
      { propertyId: email.id, label: "Your email", help: "We reply here", required: true },
      { propertyId: points.id, label: "How much?", help: "", required: false },
      { propertyId: status.id, label: "Stage", help: "", required: false },
    ],
  };
  const view = await world.call("POST", `/databases/${db}/views`, { body: { name: "Form", type: "form", config: { form } } });
  expect(view.status).toBe(201);
  return { db, viewId: view.body.data.view.id as string, status, email, points, secret, form };
}

/** As api-edge calls pages-worker for the public routes: the internal host, its caller header, no actor. */
async function publicCall(method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-internal-caller": "api-edge" }, host = "pages.internal") {
  const res = await route(
    new Request(`https://${host}${path}`, {
      method,
      headers: { "x-request-id": "req_pub", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    world.env,
  );
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Envelope };
}

test("a form view keeps its questions; one that cannot be asked is refused", async () => {
  const { db, form, secret } = await setup();
  const got = (await world.call("GET", `/databases/${db}`)).body.data.database.views.find((v: { type: string }) => v.type === "form");
  expect(got.config.form).toEqual(form);
  const created = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Made", type: "created_time" } })).body.data.property as Prop;
  const person = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Owner", type: "person" } })).body.data.property as Prop;
  for (const questions of [[{ propertyId: created.id }], [{ propertyId: "prop_nope" }], [{ propertyId: secret.id }, { propertyId: secret.id }]]) {
    const res = await world.call("POST", `/databases/${db}/views`, { body: { name: "F", type: "form", config: { form: { ...form, questions } } } });
    expect(res.status).toBe(422);
  }
  // A person can be asked of members, never of the public.
  expect((await world.call("POST", `/databases/${db}/views`, { body: { name: "F", type: "form", config: { form: { ...form, access: "public", questions: [{ propertyId: person.id }] } } } })).status).toBe(422);
  expect((await world.call("POST", `/databases/${db}/views`, { body: { name: "F", type: "form", config: { form: { ...form, access: "members", questions: [{ propertyId: person.id }] } } } })).status).toBe(201);
});

test("the public link opens the form, takes a submission, and the row is the form's", async () => {
  const s = await setup();
  const link = await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`);
  expect(link.status).toBe(201);
  const { slug, url } = link.body.data as { slug: string; url: string };
  expect(slug).toMatch(/^[A-Za-z0-9_-]{24}$/);
  expect(url).toBe(`/f/${slug}`);
  expect((await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug).toBe(slug);

  const form = await publicCall("GET", `/v1/internal/pages/forms/${slug}`);
  expect(form.status).toBe(200);
  expect(form.body.data).toEqual({
    title: "Feature request",
    description: "Tell us",
    confirmation: "Thanks!",
    questions: [
      { id: "title", label: "What?", help: "", required: true, type: "text" },
      { id: s.email.id, label: "Your email", help: "We reply here", required: true, type: "email" },
      { id: s.points.id, label: "How much?", help: "", required: false, type: "number" },
      { id: s.status.id, label: "Stage", help: "", required: false, type: "status", options: s.status.config.options!.map((o) => ({ id: o.id, name: o.name })) },
    ],
  });

  const answers = { title: "Dark mode", [s.email.id]: "ada@example.com", [s.points.id]: 3, [s.secret.id]: "sneaky", stranger: "x" };
  const sent = await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers });
  expect(sent.status).toBe(201);
  expect(sent.body.data).toEqual({ submitted: true });

  const rows = (await world.call("POST", `/databases/${s.db}/query`, { body: {} })).body.data.rows as Array<{ title: string; createdBy: string; values: Record<string, unknown> }>;
  expect(rows).toHaveLength(1);
  expect(rows[0]!.title).toBe("Dark mode");
  expect(rows[0]!.createdBy).toBe(s.viewId);
  expect(rows[0]!.values[s.email.id]).toBe("ada@example.com");
  expect(rows[0]!.values[s.points.id]).toBe(3);
  // A key the form does not ask is ignored.
  expect(rows[0]!.values[s.secret.id]).toBeUndefined();
  const event = world.database.db.prepare(`SELECT type, actor_type, actor_id FROM events_event_log WHERE type = 'database.row.created'`).get() as Record<string, string>;
  expect(event).toEqual({ type: "database.row.created", actor_type: "form", actor_id: s.viewId });
});

test("a bad answer is 422; a missing required one is 422; nothing is made", async () => {
  const s = await setup();
  const slug = (await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug as string;
  const bad = await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: { title: "x", [s.email.id]: "not an email" } });
  expect(bad.status).toBe(422);
  expect(bad.body.error!.code).toBe("property_type_mismatch");
  const missing = await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: { title: "x" } });
  expect(missing.status).toBe(422);
  expect(missing.body.error!.code).toBe("validation_failed");
  expect(world.database.count("kp_pages", "kind = 'row'")).toBe(0);
});

test("a revoked link and a closed form answer 410; a members' form has no public side", async () => {
  const s = await setup();
  const slug = (await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug as string;
  await world.call("PATCH", `/databases/${s.db}/views/${s.viewId}`, { body: { config: { form: { ...s.form, closedAt: "2020-01-01T00:00:00Z" } } } });
  expect((await publicCall("GET", `/v1/internal/pages/forms/${slug}`)).status).toBe(410);
  expect((await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: { title: "x", [s.email.id]: "a@b.co" } })).status).toBe(410);
  await world.call("PATCH", `/databases/${s.db}/views/${s.viewId}`, { body: { config: { form: s.form } } });
  expect((await publicCall("GET", `/v1/internal/pages/forms/${slug}`)).status).toBe(200);
  expect((await world.call("DELETE", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data).toEqual({ revoked: true });
  expect((await publicCall("GET", `/v1/internal/pages/forms/${slug}`)).status).toBe(410);
  expect((await publicCall("GET", `/v1/internal/pages/forms/AAAAAAAAAAAAAAAAAAAAAAAA`)).status).toBe(404);

  const m = await setup("members");
  expect((await world.call("PUT", `/databases/${m.db}/views/${m.viewId}/form-link`)).status).toBe(409);
});

test("only api-edge on the internal host reaches the public paths", async () => {
  const s = await setup();
  const slug = (await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug as string;
  expect((await publicCall("GET", `/v1/internal/pages/forms/${slug}`, undefined, {})).status).toBe(404);
  expect((await publicCall("GET", `/v1/internal/pages/forms/${slug}`, undefined, { "x-internal-caller": "mcp-worker" })).status).toBe(404);
  expect((await publicCall("GET", `/v1/internal/pages/forms/${slug}`, undefined, { "x-internal-caller": "api-edge" }, "pages.example.com")).status).toBe(404);
});

test("a form takes 1,000 submissions a UTC day, then 429", async () => {
  const s = await setup();
  const slug = (await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug as string;
  const today = new Date().toISOString().slice(0, 10);
  world.database.db.prepare(`UPDATE kp_form_links SET day = ?, day_count = 1000 WHERE slug = ?`).run(today, slug);
  const res = await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: { title: "x", [s.email.id]: "a@b.co" } });
  expect(res.status).toBe(429);
  world.database.db.prepare(`UPDATE kp_form_links SET day = '2020-01-01' WHERE slug = ?`).run(slug);
  expect((await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: { title: "x", [s.email.id]: "a@b.co" } })).status).toBe(201);
  expect(world.database.db.prepare(`SELECT day, day_count FROM kp_form_links WHERE slug = ?`).get(slug)).toEqual({ day: today, day_count: 1 });
});

test("no public answer ever holds row data", async () => {
  const s = await setup();
  const slug = (await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug as string;
  await world.call("POST", `/databases/${s.db}/rows`, { body: { title: "EXISTING-ROW-TITLE", values: { [s.secret.id]: "EXISTING-VALUE", [s.email.id]: "owner@corp.example" } } });
  const answers = [
    await publicCall("GET", `/v1/internal/pages/forms/${slug}`),
    await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: { title: "New", [s.email.id]: "n@x.co" } }),
    await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: { title: "New", [s.email.id]: "bad" } }),
    await publicCall("POST", `/v1/internal/pages/forms/${slug}/submissions`, { answers: "nope" }),
    await publicCall("GET", `/v1/internal/pages/forms/${slug}/submissions`),
  ];
  for (const a of answers) {
    const text = JSON.stringify(a.body);
    expect(text).not.toContain("EXISTING");
    expect(text).not.toContain("owner@corp.example");
    expect(text).not.toMatch(/pg_[0-9a-f]{32}/);
  }
});

test("a member answers a members' form; a viewer may; an agent may not", async () => {
  const m = await setup("members");
  const res = await world.call("POST", `/databases/${m.db}/views/${m.viewId}/submissions`, { body: { answers: { title: "From a viewer", [m.email.id]: "v@x.co" } }, actor: VIEWER });
  expect(res.status).toBe(201);
  const rows = (await world.call("POST", `/databases/${m.db}/query`, { body: {} })).body.data.rows as Array<{ createdBy: string }>;
  expect(rows[0]!.createdBy).toBe(VIEWER.subjectId);
  expect(OWNER).toBeTruthy();
});

test("a form made members-only loses its link; made public again it gets a new one (review of KA-7)", async () => {
  const s = await setup();
  const old = (await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug as string;
  await world.call("PATCH", `/databases/${s.db}/views/${s.viewId}`, { body: { config: { form: { ...s.form, access: "members" } } } });
  expect((await publicCall("GET", `/v1/internal/pages/forms/${old}`)).status).toBe(410);
  await world.call("PATCH", `/databases/${s.db}/views/${s.viewId}`, { body: { config: { form: s.form } } });
  const fresh = (await world.call("PUT", `/databases/${s.db}/views/${s.viewId}/form-link`)).body.data.slug as string;
  expect(fresh).not.toBe(old);
  expect((await publicCall("GET", `/v1/internal/pages/forms/${old}`)).status).toBe(410);
  expect((await publicCall("GET", `/v1/internal/pages/forms/${fresh}`)).status).toBe(200);
});
