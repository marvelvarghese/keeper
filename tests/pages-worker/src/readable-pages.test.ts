import { BUILDER, OUTSIDER, OWNER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

// KG-17: which of many pages the caller may read, for another Worker.

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function page(title: string, parentId?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}) } });
  const id = res.body.data.page.id as string;
  await world.call("POST", `/pages/${id}/blocks`, { body: { blocks: [{ type: "paragraph", content: `text of ${title}` }] } });
  return id;
}
const ask = (body: unknown, actor: Actor = BUILDER, extra: Record<string, unknown> = {}) =>
  world.call("POST", "/readable-pages", { actor, body, ...extra });

test("answers only the pages the caller may open, in the order asked", async () => {
  const open = await page("Open");
  const secret = await page("Secret");
  const under = await page("Under", secret);
  const last = await page("Last");
  world.database.db
    .prepare(`INSERT INTO kp_page_restrictions (page_id, org_id, created_by, created_at) SELECT id, org_id, ?, '2026-12-22' FROM kp_pages WHERE id = ?`)
    .run(OWNER.subjectId, pageUuid(secret));
  const missing = `pg_${"9".repeat(32)}`;
  const pageIds = [last, secret, under, missing, open];
  const res = await ask({ pageIds });
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual({ pageIds: [last, open] });

  const full = await ask({ pageIds, content: true });
  expect((full.body.data.pages as Array<{ pageId: string }>).map((p) => p.pageId)).toEqual([last, open]);
  expect(full.body.data.failed).toBe(0);
  expect(JSON.stringify(full.body)).toContain("text of Open");
  expect(JSON.stringify(full.body)).not.toMatch(/Secret|Under/);
});

test("refuses strangers, agents, other methods and bad lists", async () => {
  const open = await page("Open");
  expect((await ask({ pageIds: [open] }, OUTSIDER)).status).toBe(404);
  expect((await ask({ pageIds: [open] }, BUILDER, { headers: { "x-agent-connection-id": `agc_${"1".repeat(32)}` } })).status).toBe(404);
  expect((await world.call("GET", "/readable-pages")).status).toBe(405);
  expect((await ask({ pageIds: ["nope"] })).status).toBe(422);
  expect((await ask({})).status).toBe(422);
  expect((await ask({ pageIds: Array.from({ length: 11 }, () => open), content: true })).status).toBe(422);
});
