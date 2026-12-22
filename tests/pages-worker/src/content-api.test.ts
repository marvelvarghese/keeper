// KU-1: page content over the REST API as Markdown.
import { AGENT, createWorld, ORG_B_PUBLIC, OUTSIDER, OWNER, VIEWER, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const ARTICLE = "# Plan\n\nFirst *words*.\n\n- one\n- two\n\n```js\nconst a = 1;\n```";

async function create(body: Record<string, unknown>, actor = OWNER) {
  const res = await world.call("POST", "/pages", { body, actor });
  expect({ status: res.status, error: res.body.error }).toEqual({ status: 201, error: undefined });
  return res.body.data.page.id as string;
}
const markdownOf = async (id: string, actor = OWNER) =>
  (await world.call("GET", `/pages/${id}/content?format=markdown`, { actor })).body.data.markdown as string;

describe("KU-1: content as Markdown", () => {
  it("creates a page with content in one request, and reads the same back", async () => {
    const id = await create({ title: "From a script", content: { markdown: ARTICLE } });
    // Two passes: Markdown has several spellings, so the fixed point is what counts.
    const first = await markdownOf(id);
    expect(first).toContain("Plan");
    expect(first).toContain("const a = 1;");
    expect(first).not.toContain("<!-- id:");
    const again = await create({ title: "Again", content: { markdown: first } });
    expect(await markdownOf(again)).toBe(first);
    // The seed's empty paragraph is not left on top.
    const blocks = (await world.call("GET", `/pages/${id}/blocks`)).body.data.blocks as Array<{ type: string; text: string }>;
    expect(blocks[0]).toMatchObject({ type: "heading", text: "Plan" });
  });

  it("appends at the end and after a block", async () => {
    const id = await create({ content: { markdown: "one" } });
    const end = await world.call("POST", `/pages/${id}/content`, { body: { markdown: "three" } });
    expect(end.status).toBe(201);
    expect(end.body.data.blockIds).toHaveLength(1);
    const blocks = (await world.call("GET", `/pages/${id}/blocks`)).body.data.blocks as Array<{ id: string }>;
    const mid = await world.call("POST", `/pages/${id}/content`, { body: { markdown: "two", after: blocks[0]!.id } });
    expect(mid.status).toBe(201);
    expect((await markdownOf(id)).split(/\n+/)).toEqual(["one", "two", "three"]);
    const lost = await world.call("POST", `/pages/${id}/content`, { body: { markdown: "x", after: "nope" } });
    expect({ status: lost.status, code: lost.body.error?.code }).toEqual({ status: 404, code: "block_not_found" });
  });

  it("gives block ids when asked, to write after them", async () => {
    const id = await create({ content: { markdown: "one" } });
    const res = await world.call("GET", `/pages/${id}/content?format=markdown&blockIds=1`);
    expect(res.body.data.markdown).toMatch(/^<!-- id:[^\s]+ -->\s+one$/);
  });

  it("stores a key's append as an agent version that can be restored", async () => {
    const id = await create({ content: { markdown: "a person's words" } });
    const res = await world.call("POST", `/pages/${id}/content`, { body: { markdown: "a script's words" }, actor: AGENT });
    expect(res.status).toBe(201);
    const versions = (await world.call("GET", `/pages/${id}/versions`)).body.data.versions as Array<{ id: string; reason: string; actor: string }>;
    const agents = versions.filter((v) => v.reason === "agent");
    expect(agents.some((v) => v.actor === AGENT.subjectId)).toBe(true);
    // The state kept from before the script wrote is there to go back to.
    const before = versions.find((v) => v.actor === OWNER.subjectId)!;
    expect((await world.call("POST", `/pages/${id}/versions/${before.id}/restore`)).status).toBe(200);
    const restored = await markdownOf(id);
    expect(restored).toContain("a person's words");
    expect(restored).not.toContain("a script's words");
  });

  it("refuses who may not write, and hides the page from who may not read", async () => {
    const id = await create({ content: { markdown: "x" } });
    expect((await world.call("POST", `/pages/${id}/content`, { body: { markdown: "y" }, actor: VIEWER })).status).toBe(404);
    expect((await world.call("GET", `/pages/${id}/content?format=markdown`, { actor: OUTSIDER, org: ORG_B_PUBLIC })).status).toBe(404);
    expect((await world.call("POST", "/pages", { body: { content: { markdown: "y" } }, actor: VIEWER })).status).toBe(404);
  });

  it("refuses Markdown it cannot make a page of, writing nothing", async () => {
    const pages = world.database.count("kp_pages");
    const deep = `${">".repeat(30)} deep`;
    for (const content of [{ markdown: 7 }, {}, "text", { markdown: deep }, { markdown: "a\n\n".repeat(300) }, { markdown: "x".repeat(262_145) }]) {
      const res = await world.call("POST", "/pages", { body: { content } });
      expect({ status: res.status, field: Object.keys((res.body.error?.details.fields ?? {}) as object)[0] }).toEqual({ status: 422, field: "content.markdown" });
    }
    expect((await world.call("POST", "/pages", { body: { kind: "database", content: { markdown: "x" } } })).status).toBe(422);
    expect(world.database.count("kp_pages")).toBe(pages);
    const id = await create({});
    for (const body of [{}, { markdown: "" }, { markdown: "  \n" }, { markdown: "x", after: 3 }]) {
      expect((await world.call("POST", `/pages/${id}/content`, { body })).status).toBe(422);
    }
    expect((await world.call("GET", `/pages/${id}/content?format=pdf`)).status).toBe(422);
  });

  it("puts a page whose content could not be stored in the trash and says so", async () => {
    world.database.intercept = (query) => {
      if (/INSERT INTO kp_blocks/i.test(query)) throw new Error("no");
    };
    const res = await world.call("POST", "/pages", { body: { title: "Half", content: { markdown: "x" } } });
    world.database.intercept = null;
    expect(res.status).toBeGreaterThanOrEqual(409);
    expect(world.database.count("kp_pages", "title = 'Half' AND trashed_at IS NULL")).toBe(0);
  });

  it("keeps the small limit for a create without content", async () => {
    const res = await world.call("POST", "/pages", { rawBody: `{"title":"x","pad":"${"y".repeat(20_000)}"}` });
    expect(res.status).toBe(413);
  });

  it("without a format, still answers the editor's blocks (mcp-worker reads them)", async () => {
    const id = await create({ content: { markdown: "x" } });
    const res = await world.call("GET", `/pages/${id}/content`);
    expect(Array.isArray(res.body.data.blocks)).toBe(true);
  });
});
