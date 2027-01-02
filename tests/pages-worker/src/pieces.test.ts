import { pieceProps } from "@saas/contracts/pieces";
import { createWorld, type World } from "./harness";

// keeper-apps KQ-2: a piece is a block with settings that the one validator
// reads. What an agent writes is held to it, and its name is what search finds.

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function page(body: Record<string, unknown>): Promise<string> {
  const res = await world.call("POST", "/pages", { body });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

describe("pieces (KQ-2)", () => {
  it("a page holding one needs schema version 10, and its text is its name", async () => {
    const db = await page({ kind: "database", title: "Fills" });
    const p = await page({ title: "Petrol" });
    const props = pieceProps({ kind: "goal", look: "gauge", label: "Budget", goal: 12000, of: { db, fn: "count" } });
    const res = await world.call("POST", `/pages/${p}/blocks`, { body: { blocks: [{ type: "piece", props }] } });
    expect(res.status).toBe(201);
    expect((await world.call("GET", `/pages/${p}/doc`)).body.data.schemaVersion).toBe(10);
    const rows = (await world.call("GET", `/pages/${p}/blocks`)).body.data.blocks as Array<{ type: string; text: string; props: unknown }>;
    expect(rows.find((r) => r.type === "piece")).toMatchObject({ text: "Budget", props });
  });

  it.each([
    [{ kind: "goal", spec: "{}" }, /needs of/],
    [{ kind: "iframe", spec: "{}" }, /no piece called/],
    [{ kind: "header", spec: '{"label":"<script>"}' }, /no link, markup/],
    [{}, /no piece called/],
  ])("refuses an agent's piece with %j", async (props, message) => {
    const p = await page({ title: "P" });
    const res = await world.call("POST", `/pages/${p}/blocks`, { body: { blocks: [{ type: "piece", props }] } });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toMatch(message);
  });
});
