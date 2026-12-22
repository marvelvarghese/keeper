import { serializeActions } from "@saas/contracts/actions";
import { OWNER, VIEWER, createWorld, type World } from "./harness";

// keeper-blocks KB-6: a button runs its actions as whoever clicks it, through
// the routes they already use. These are the server's halves: a viewer's
// add_row is refused by the rows route, and a button an agent writes must
// carry actions the shared validator accepts.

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

describe("buttons (KB-6)", () => {
  it("a viewer's add_row click is refused by the existing route; an editor's adds the row", async () => {
    const db = await page({ kind: "database", title: "Tasks" });
    const refused = await world.call("POST", `/databases/${db}/rows`, { actor: VIEWER, body: { title: "From a button" } });
    expect([403, 404]).toContain(refused.status);
    const made = await world.call("POST", `/databases/${db}/rows`, { actor: OWNER, body: { title: "From a button" } });
    expect(made.status).toBe(201);
  });

  it("a page holding a button needs schema version 8, and its row's text is its label", async () => {
    const p = await page({ title: "With a button" });
    const actions = serializeActions([{ type: "open_url", url: "https://example.com/" }]);
    const res = await world.call("POST", `/pages/${p}/blocks`, { body: { blocks: [{ type: "button", props: { label: "Open", actions } }] } });
    expect(res.status).toBe(201);
    expect((await world.call("GET", `/pages/${p}/doc`)).body.data.schemaVersion).toBe(8);
    const rows = (await world.call("GET", `/pages/${p}/blocks`)).body.data.blocks as Array<{ type: string; text: string }>;
    expect(rows.find((r) => r.type === "button")?.text).toBe("Open");
  });

  it.each([
    ['[{"type":"open_url","url":"javascript:alert(1)"}]'],
    ['[{"type":"run_shell"}]'],
    ["not json"],
  ])("refuses an agent's button with actions %s", async (actions) => {
    const p = await page({ title: "P" });
    const res = await world.call("POST", `/pages/${p}/blocks`, { body: { blocks: [{ type: "button", props: { label: "x", actions } }] } });
    expect(res.status).toBe(422);
  });
});
