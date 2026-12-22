import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

function mockFetch(status: number, data: unknown) {
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ data, meta: { requestId: "req_1", cursor: null } }, { status }),
  );
}

function client(fetchImpl: ReturnType<typeof mockFetch>): Keeper {
  return new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "sps_ses_test" },
    fetch: fetchImpl as unknown as typeof fetch,
  });
}

const ORG = "org_1";
const DB = "pg_db";
const BASE = "https://api.example.com/v1/organizations/org_1";

describe("client.databases (KD-4)", () => {
  const calls: Array<[string, (k: Keeper) => Promise<unknown>, string, string, unknown?]> = [
    ["create", (k) => k.databases.create(ORG, { title: "Tasks" }), "POST", `${BASE}/pages`, { title: "Tasks", kind: "database" }],
    ["get", (k) => k.databases.get(ORG, DB), "GET", `${BASE}/databases/pg_db`],
    ["listProperties", (k) => k.databases.listProperties(ORG, DB), "GET", `${BASE}/databases/pg_db/properties`],
    ["createProperty", (k) => k.databases.createProperty(ORG, DB, { name: "Due", type: "date" }), "POST", `${BASE}/databases/pg_db/properties`, { name: "Due", type: "date" }],
    ["updateProperty", (k) => k.databases.updateProperty(ORG, DB, "prop_1", { name: "When" }), "PATCH", `${BASE}/databases/pg_db/properties/prop_1`, { name: "When" }],
    ["deleteProperty", (k) => k.databases.deleteProperty(ORG, DB, "prop_1"), "DELETE", `${BASE}/databases/pg_db/properties/prop_1`],
    ["listViews", (k) => k.databases.listViews(ORG, DB), "GET", `${BASE}/databases/pg_db/views`],
    ["createView", (k) => k.databases.createView(ORG, DB, { name: "Board", type: "board" }), "POST", `${BASE}/databases/pg_db/views`, { name: "Board", type: "board" }],
    ["updateView", (k) => k.databases.updateView(ORG, DB, "view_1", { name: "B" }), "PATCH", `${BASE}/databases/pg_db/views/view_1`, { name: "B" }],
    ["deleteView", (k) => k.databases.deleteView(ORG, DB, "view_1"), "DELETE", `${BASE}/databases/pg_db/views/view_1`],
    ["createRow", (k) => k.databases.createRow(ORG, DB, { title: "Row", values: { prop_1: 3 } }), "POST", `${BASE}/databases/pg_db/rows`, { title: "Row", values: { prop_1: 3 } }],
    ["updateValues", (k) => k.databases.updateValues(ORG, "pg_row", { prop_1: null }), "PATCH", `${BASE}/pages/pg_row/values`, { prop_1: null }],
    ["query", (k) => k.databases.query(ORG, DB, { viewId: "view_1", limit: 10 }), "POST", `${BASE}/databases/pg_db/query`, { viewId: "view_1", limit: 10 }],
    ["myTasks", (k) => k.databases.myTasks(ORG), "GET", `${BASE}/my-tasks`],
    // KA-7: forms.
    ["formLink", (k) => k.databases.formLink(ORG, DB, "view_1"), "PUT", `${BASE}/databases/pg_db/views/view_1/form-link`],
    ["revokeFormLink", (k) => k.databases.revokeFormLink(ORG, DB, "view_1"), "DELETE", `${BASE}/databases/pg_db/views/view_1/form-link`],
    ["submitForm", (k) => k.databases.submitForm(ORG, DB, "view_1", { answers: { title: "x" } }), "POST", `${BASE}/databases/pg_db/views/view_1/submissions`, { answers: { title: "x" } }],
    ["publicForm", (k) => k.databases.publicForm("slug_1"), "GET", "https://api.example.com/v1/public/forms/slug_1"],
    ["submitPublicForm", (k) => k.databases.submitPublicForm("slug_1", { answers: {} }), "POST", "https://api.example.com/v1/public/forms/slug_1/submissions", { answers: {} }],
    // KU-4: automations.
    ["listAutomations", (k) => k.databases.listAutomations(ORG, DB), "GET", `${BASE}/databases/pg_db/automations`],
    ["createAutomation", (k) => k.databases.createAutomation(ORG, DB, { name: "A", triggers: [{ type: "row.created" }], actions: [{ type: "emit_event", label: "x" }] }), "POST", `${BASE}/databases/pg_db/automations`, { name: "A", triggers: [{ type: "row.created" }], actions: [{ type: "emit_event", label: "x" }] }],
    ["updateAutomation", (k) => k.databases.updateAutomation(ORG, DB, "aut_1", { enabled: false }), "PATCH", `${BASE}/databases/pg_db/automations/aut_1`, { enabled: false }],
    ["deleteAutomation", (k) => k.databases.deleteAutomation(ORG, DB, "aut_1"), "DELETE", `${BASE}/databases/pg_db/automations/aut_1`],
    ["listAutomationRuns", (k) => k.databases.listAutomationRuns(ORG, DB, "aut_1", { limit: 5 }), "GET", `${BASE}/databases/pg_db/automations/aut_1/runs?limit=5`],
    ["retryAutomationRun", (k) => k.databases.retryAutomationRun(ORG, DB, "aut_1", "arn_1"), "POST", `${BASE}/databases/pg_db/automations/aut_1/runs/arn_1/retry`],
    // KA-4: grouped counts and sums.
    ["aggregate", (k) => k.databases.aggregate(ORG, DB, { aggregate: { fn: "count" } }), "POST", `${BASE}/databases/pg_db/aggregate`, { aggregate: { fn: "count" } }],
    // KA-3: a formula checked.
    ["checkFormula", (k) => k.databases.checkFormula(ORG, DB, "1 + 1"), "POST", `${BASE}/formulas/check`, { databaseId: DB, source: "1 + 1" }],
    // KA-2: relations.
    ["relations", (k) => k.databases.relations(ORG, "pg_row", "prop_1", { cursor: "50" }), "GET", `${BASE}/pages/pg_row/relations/prop_1?cursor=50`],
    ["replaceRelations", (k) => k.databases.replaceRelations(ORG, "pg_row", "prop_1", ["pg_a"]), "PUT", `${BASE}/pages/pg_row/relations/prop_1`, { targetRowIds: ["pg_a"] }],
    ["changeRelations", (k) => k.databases.changeRelations(ORG, "pg_row", "prop_1", { add: ["pg_a"] }), "POST", `${BASE}/pages/pg_row/relations/prop_1`, { add: ["pg_a"] }],
  ];

  it.each(calls)("%s calls its route", async (_name, call, method, url, body) => {
    const fetchImpl = mockFetch(200, { ok: true });
    await call(client(fetchImpl));
    const [gotUrl, init] = fetchImpl.mock.calls[0]!;
    expect(gotUrl).toBe(url);
    expect(init?.method ?? "GET").toBe(method);
    if (body !== undefined) expect(JSON.parse(String(init?.body))).toEqual(body);
  });

  it("answers the data of the envelope, typed", async () => {
    const rows = { rows: [{ id: "pg_r", title: "A", values: {} }], nextCursor: null };
    const res = await client(mockFetch(200, rows)).databases.query(ORG, DB);
    expect(res.rows[0]!.id).toBe("pg_r");
  });

  it("a wrong value surfaces the API's code", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: { code: "property_type_mismatch", message: "Must be a number", details: { property: "prop_1" }, requestId: "r" } }, { status: 422 }),
    );
    await expect(client(fetchImpl as never).databases.updateValues(ORG, "pg_row", { prop_1: "x" })).rejects.toMatchObject({
      code: "property_type_mismatch",
    });
  });
});
