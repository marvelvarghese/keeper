// KA-5: timeline and gallery views — their config checked, and a query's
// previews (the row's cover and its body's first image) for gallery cards.

import { createWorld, pageUuid, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function setup() {
  const res = await world.call("POST", "/pages", { body: { kind: "database", title: "Tasks" } });
  const db = res.body.data.page.id as string;
  const due = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "Due", type: "date" } })).body.data.property.id as string;
  const end = (await world.call("POST", `/databases/${db}/properties`, { body: { name: "End", type: "date" } })).body.data.property.id as string;
  return { db, due, end };
}

test("a timeline and a gallery view are made with their config, checked", async () => {
  const { db, due, end } = await setup();
  const t = await world.call("POST", `/databases/${db}/views`, {
    body: { name: "Timeline", type: "timeline", config: { startPropertyId: due, endPropertyId: end, zoom: "quarter", showTable: false } },
  });
  expect(t.status).toBe(201);
  expect(t.body.data.view.config).toEqual({ startPropertyId: due, endPropertyId: end, zoom: "quarter", showTable: false });
  const g = await world.call("POST", `/databases/${db}/views`, {
    body: { name: "Gallery", type: "gallery", config: { cardPreview: "content", cardSize: "large", fitImage: true, visible: ["title", due] } },
  });
  expect(g.status).toBe(201);
  expect(g.body.data.view.config).toEqual({ cardPreview: "content", cardSize: "large", fitImage: true, visible: ["title", due] });
  for (const config of [{ zoom: "decade" }, { cardSize: "huge" }, { startPropertyId: "prop_nope" }, { endPropertyId: 3 }, { fitImage: "yes" }]) {
    expect((await world.call("POST", `/databases/${db}/views`, { body: { name: "X", type: "timeline", config } })).status).toBe(422);
  }
  const cleared = await world.call("PATCH", `/databases/${db}/views/${t.body.data.view.id}`, { body: { config: { startPropertyId: due, endPropertyId: null } } });
  expect(cleared.body.data.view.config).toEqual({ startPropertyId: due, endPropertyId: null });
});

test("a query with previews answers each row's cover and its body's first image", async () => {
  const { db } = await setup();
  const a = (await world.call("POST", `/databases/${db}/rows`, { body: { title: "A" } })).body.data.page.id as string;
  const b = (await world.call("POST", `/databases/${db}/rows`, { body: { title: "B" } })).body.data.page.id as string;
  await world.call("PATCH", `/pages/${a}`, { body: { cover: "preset:sky" } });
  const org = (world.database.db.prepare(`SELECT org_id FROM kp_pages WHERE id = ?`).get(pageUuid(b)) as { org_id: string }).org_id;
  const block = world.database.db.prepare(`INSERT INTO kp_blocks (page_id, id, org_id, parent_id, position, depth, type, props, text) VALUES (?, ?, ?, NULL, ?, 0, ?, ?, '')`);
  block.run(pageUuid(b), "p1", org, 0, "paragraph", "{}");
  block.run(pageUuid(b), "i2", org, 2, "image", JSON.stringify({ url: "keeper://file/file_00000000000000000000000000000002" }));
  block.run(pageUuid(b), "i1", org, 1, "image", JSON.stringify({ url: "keeper://file/file_00000000000000000000000000000001" }));
  const res = await world.call("POST", `/databases/${db}/query`, { body: { previews: true } });
  const rows = res.body.data.rows as Array<{ title: string; cover: string | null; preview: { url: string } | null }>;
  expect(rows.map((r) => [r.title, r.cover, r.preview])).toEqual([
    ["A", "preset:sky", null],
    ["B", null, { url: "keeper://file/file_00000000000000000000000000000001" }],
  ]);
  const plain = await world.call("POST", `/databases/${db}/query`, { body: {} });
  expect(plain.body.data.rows[0].preview).toBeUndefined();
});
