import { BUILDER, createWorld, OUTSIDER, OWNER, type World } from "./harness.js";

// KG-23: GET /pages?all=1, the library — every live page, flat and sorted.

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createPage(body: Record<string, unknown>, actor = OWNER): Promise<string> {
  const res = await world.call("POST", "/pages", { body, actor });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

type Row = { id: string; title: string; root: { id: string; title: string } };

describe("KG-23: the library", () => {
  it("lists every live page with its top-level page, and pages through by cursor", async () => {
    const alpha = await createPage({ title: "Alpha" });
    const notes = await createPage({ title: "Notes", parentId: alpha });
    const deep = await createPage({ title: "Deep", parentId: notes });
    const beta = await createPage({ title: "beta" });
    const gone = await createPage({ title: "Gone", parentId: beta });
    expect((await world.call("DELETE", `/pages/${gone}`)).status).toBe(200);

    const byTitle = await world.call("GET", "/pages?all=1&sort=title&limit=2");
    expect(byTitle.status).toBe(200);
    const first = byTitle.body.data.pages as Row[];
    expect(first.map((p) => p.title)).toEqual(["Alpha", "beta"]);
    expect(byTitle.body.meta?.cursor).toBeTruthy();
    const next = await world.call("GET", `/pages?all=1&sort=title&limit=2&cursor=${encodeURIComponent(byTitle.body.meta!.cursor!)}`);
    const second = next.body.data.pages as Row[];
    expect(second.map((p) => [p.title, p.root.title])).toEqual([
      ["Deep", "Alpha"],
      ["Notes", "Alpha"],
    ]);
    expect(next.body.meta?.cursor).toBeNull();
    expect(second.map((p) => p.root.id)).toEqual([alpha, alpha]);
    expect([...first, ...second].map((p) => p.id)).not.toContain(gone);
    expect([...first, ...second].map((p) => p.id)).toContain(deep);

    const underBeta = await world.call("GET", `/pages?all=1&root=${beta}`);
    expect((underBeta.body.data.pages as Row[]).map((p) => p.title)).toEqual(["beta"]);
  });

  it("keeps to the caller's own pages with mine=1", async () => {
    await createPage({ title: "Owner's" });
    await createPage({ title: "Builder's" }, BUILDER);
    const mine = await world.call("GET", "/pages?all=1&mine=1", { actor: BUILDER });
    expect((mine.body.data.pages as Row[]).map((p) => p.title)).toEqual(["Builder's"]);
  });

  it("refuses bad parameters and outsiders", async () => {
    await createPage({ title: "Alpha" });
    expect((await world.call("GET", "/pages?all=1&sort=size")).status).toBe(422);
    expect((await world.call("GET", "/pages?all=1&limit=101")).status).toBe(422);
    expect((await world.call("GET", "/pages?all=1&cursor=nonsense")).status).toBe(422);
    expect((await world.call("GET", "/pages?all=1&root=pg_nope")).status).toBe(422);
    // A non-member learns nothing, as on every other route: the workspace is not found.
    expect((await world.call("GET", "/pages?all=1", { actor: OUTSIDER })).status).toBe(404);
  });

  it("confines an agent to its subtree", async () => {
    const root = await createPage({ title: "Project" });
    const inside = await createPage({ title: "Inside", parentId: root });
    await createPage({ title: "Outside" });
    const conn = await world.call("POST", "/agent-connections", { body: { name: "Reader", access: "read", rootPageId: root } });
    const id = conn.body.data.connection.id as string;
    const listed = await world.call("GET", "/pages?all=1&sort=title", { headers: { "x-agent-connection-id": id } });
    expect(listed.status).toBe(200);
    expect((listed.body.data.pages as Row[]).map((p) => p.id)).toEqual([inside, root]);
  });
});
