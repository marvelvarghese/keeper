// keeper-release KR-22: which files a copy made from a template brings along.

import { BUILDER, OWNER, createWorld, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function ok(method: string, path: string, body?: unknown, actor: Actor = OWNER) {
  const res = await world.call(method, path, { actor, ...(body === undefined ? {} : { body }) });
  expect(res.status).toBeLessThan(300);
  return res.body.data;
}
const page = async (title: string, parentId?: string): Promise<string> => (await ok("POST", "/pages", { title, ...(parentId ? { parentId } : {}) })).page.id;
const upload = async (on: string): Promise<string> => {
  const res = await world.call("POST", `/pages/${on}/files`, { rawBody: "png", headers: { "content-type": "image/png", "content-length": "3", "x-file-name": "pic.png" } });
  expect(res.status).toBe(201);
  return res.body.data.file.id;
};
const show = (on: string, file: string) => ok("POST", `/pages/${on}/blocks`, { blocks: [{ type: "image", props: { url: `keeper://file/${file}`, name: "pic.png" } }] });
const shown = async (on: string): Promise<string> => /keeper:\/\/file\/(file_[0-9a-f]+)/.exec(JSON.stringify((await ok("GET", `/pages/${on}/content`)).blocks))![1]!;
const use = async (id: string, body: Record<string, unknown> = {}): Promise<string> => (await ok("POST", `/templates/${id}/use`, body)).page.id;
const opens = async (file: string, actor: Actor) => (await world.call("GET", `/files/${file}`, { actor })).status === 200;

/** A template open to the workspace that shows a file kept on `home`. */
async function templateShowing(home: string, under?: string): Promise<{ template: string; file: string }> {
  const file = await upload(home);
  const template = await page("Weekly", under);
  await show(template, file);
  await ok("PUT", `/pages/${template}/template`);
  return { template, file };
}

describe("a file of a page outside the template", () => {
  test("stays with the page it is on, for the people of that page", async () => {
    const home = await page("Private");
    await ok("PUT", `/pages/${home}/restriction`);
    const { template, file } = await templateShowing(home);
    expect(await opens(file, BUILDER)).toBe(false);
    const inCopy = await shown(await use(template));
    expect([await opens(inCopy, OWNER), await opens(inCopy, BUILDER)]).toEqual([true, false]);
    expect(inCopy).toBe(file);
  });

  test("comes along when that page is for the same people as the copy", async () => {
    const { template, file } = await templateShowing(await page("Open"));
    const inCopy = await shown(await use(template));
    expect(inCopy).not.toBe(file);
    expect(await opens(inCopy, BUILDER)).toBe(true);

    const above = await page("Private");
    const inside = await templateShowing(await page("Beside", above), above);
    await ok("PUT", `/pages/${above}/restriction`);
    const beside = await shown(await use(inside.template, { parentId: above }));
    expect(beside).not.toBe(inside.file);
    expect([await opens(beside, OWNER), await opens(beside, BUILDER)]).toEqual([true, false]);
  });

  test("the template's own files always come along", async () => {
    const template = await page("Weekly");
    const file = await upload(template);
    await show(template, file);
    await ok("PUT", `/pages/${template}/template`);
    await ok("PUT", `/pages/${template}/restriction`);
    const inCopy = await shown(await use(template));
    expect(inCopy).not.toBe(file);
    expect([await opens(inCopy, OWNER), await opens(inCopy, BUILDER)]).toEqual([true, false]);
  });
});
