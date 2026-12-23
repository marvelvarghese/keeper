// keeper-release KR-22: which files a copy made from a template brings along.

import { BUILDER, OWNER, createWorld, pageUuid, type Actor, type World } from "./harness.js";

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

  test("stays when the copy goes to guests, or on the web, and its page does not", async () => {
    const { template, file } = await templateShowing(await page("Open"));
    const client = await page("Client");
    await ok("PUT", `/pages/${client}/grants`, { principal: { email: "guest@example.com" }, role: "view" });
    const web = await page("On the web");
    await ok("PUT", `/pages/${web}/public-link`, {});
    for (const parentId of [client, web]) expect(await shown(await use(template, { parentId }))).toBe(file);
    // With a page of the same guest, it comes along.
    const theirs = await page("Theirs");
    await ok("PUT", `/pages/${theirs}/grants`, { principal: { email: "guest@example.com" }, role: "view" });
    const both = await templateShowing(theirs);
    expect(await shown(await use(both.template, { parentId: client }))).not.toBe(both.file);
  });

  test("shown on a restricted page and an open one, it opens for the people of the open one", async () => {
    const template = await page("Weekly");
    const closed = await page("Closed", template);
    const open = await page("Open", template);
    const file = await upload(await page("Home"));
    for (const id of [closed, open]) await show(id, file);
    await ok("PUT", `/pages/${closed}/restriction`);
    await ok("PUT", `/pages/${template}/template`);
    const pages = (await ok("GET", `/pages?parent=${await use(template)}`)).pages as Array<{ id: string; title: string }>;
    const inOpen = await shown(pages.find((p) => p.title === "Open")!.id);
    expect(inOpen).not.toBe(file);
    expect(await opens(inOpen, BUILDER)).toBe(true);
    expect(await shown(pages.find((p) => p.title === "Closed")!.id)).toBe(inOpen);
  });

  test("a cover is as any file: it comes along, or keeps its page's", async () => {
    const template = await page("Weekly");
    await ok("PUT", `/pages/${template}/template`);
    const cover = async (home: string) => {
      const file = await upload(home);
      world.database.db.prepare(`UPDATE kp_pages SET cover = ? WHERE id = ?`).run(file, pageUuid(template));
      return [file, (await ok("GET", `/pages/${await use(template)}`)).page.cover as string] as const;
    };
    const [own, copied] = await cover(template);
    expect([copied === own, await opens(copied, BUILDER)]).toEqual([false, true]);
    const secret = await page("Private");
    await ok("PUT", `/pages/${secret}/restriction`);
    const [kept, same] = await cover(secret);
    expect([same, await opens(same, BUILDER)]).toEqual([kept, false]);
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
