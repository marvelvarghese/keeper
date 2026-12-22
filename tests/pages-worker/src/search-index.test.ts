// KS-1: every page has a full-text row and its outgoing links, written by the
// merge in its batch, rewritten by a rename, deleted by a purge, and rebuilt
// by GET doc when they are behind the document.

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { rebuildLinksIfBehind } from "@pages-worker/handlers/doc";
import { ORG_A, createWorld, executorFor, fromBase64, pageUuid, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

async function createPage(title: string, parentId?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function append(pageId: string, blocks: unknown[]) {
  const res = await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks } });
  expect(res.status).toBe(201);
}

function match(query: string): string[] {
  const org = `o${ORG_A.replace(/-/g, "")}`;
  return (
    world.database.db
      .prepare(
        `SELECT d.page_id FROM kp_search_fts f JOIN kp_search_docs d ON d.rid = f.rowid
         WHERE kp_search_fts MATCH ? ORDER BY d.page_id`,
      )
      .all(`org:${org} AND ${query}`) as Array<{ page_id: string }>
  ).map((r) => r.page_id);
}

function links(pageId: string): Array<{ target: string }> {
  return world.database.db
    .prepare(`SELECT target_page_id AS target FROM kp_links WHERE source_page_id = ? ORDER BY target_page_id`)
    .all(pageUuid(pageId)) as Array<{ target: string }>;
}

describe("the full-text row and the links (KS-1)", () => {
  test("a merge writes the page's text and its links in its batch", async () => {
    const target = await createPage("Roadmap");
    const other = await createPage("Glossary");
    const page = await createPage("Notes");
    world.database.batches.length = 0;
    await append(page, [
      { type: "paragraph", content: "the quarterly zeppelin plan" },
      { type: "paragraph", content: [{ type: "pageLink", props: { pageId: target } }] },
      { type: "paragraph", content: [{ type: "link", href: `/w/acme/p/${other}`, content: "glossary" }] },
    ]);
    // One batch carried the projection, the search row and the links.
    const writes = world.database.batches.filter((b) => b.some((sql) => /kp_blocks/.test(sql)));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.some((sql) => /kp_search_fts/.test(sql))).toBe(true);
    expect(writes[0]!.some((sql) => /kp_links/.test(sql))).toBe(true);

    expect(match("zeppelin")).toEqual([pageUuid(page)]);
    expect(links(page).map((l) => l.target).sort()).toEqual([pageUuid(target), pageUuid(other)].sort());
    const seq = world.database.db.prepare(`SELECT links_seq FROM kp_search_docs WHERE page_id = ?`).get(pageUuid(page)) as { links_seq: number };
    const docSeq = world.database.db.prepare(`SELECT seq FROM kp_page_docs WHERE page_id = ?`).get(pageUuid(page)) as { seq: number };
    expect(seq.links_seq).toBe(docSeq.seq);
  });

  test("a later merge replaces the text and the links, never adds to them", async () => {
    const target = await createPage("Roadmap");
    const page = await createPage("Notes");
    await append(page, [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: target } }, " walrus"] }]);
    const blockId = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks.find(
      (b: { text: string }) => b.text.includes("walrus"),
    ).id as string;
    const replaced = await world.call("PATCH", `/pages/${page}/blocks/${blockId}`, { body: { block: { type: "paragraph", content: "narwhal" } } });
    expect([200, 201]).toContain(replaced.status);
    expect(match("walrus")).toEqual([]);
    expect(match("narwhal")).toEqual([pageUuid(page)]);
    expect(links(page)).toEqual([]);
  });

  test("a rename rewrites the title in the rename's batch", async () => {
    const page = await createPage("Plain");
    await append(page, [{ type: "paragraph", content: "body" }]);
    world.database.batches.length = 0;
    expect((await world.call("PATCH", `/pages/${page}`, { body: { title: "Platypus" } })).status).toBe(200);
    expect(world.database.batches.some((b) => b.some((s) => /UPDATE kp_pages/.test(s)) && b.some((s) => /kp_search_fts/.test(s)))).toBe(true);
    expect(match("title:platypus")).toEqual([pageUuid(page)]);
    expect(match("title:plain")).toEqual([]);
  });

  test("a purge deletes the search row and the links, both ways", async () => {
    const target = await createPage("Target");
    const page = await createPage("Source");
    await append(page, [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: target } }, " ocelot"] }]);
    expect((await world.call("DELETE", `/pages/${target}`)).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${target}?permanent=1`)).status).toBeLessThan(300);
    expect(world.database.count("kp_links", `target_page_id = '${pageUuid(target)}'`)).toBe(0);
    expect((await world.call("DELETE", `/pages/${page}`)).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${page}?permanent=1`)).status).toBeLessThan(300);
    expect(match("ocelot")).toEqual([]);
    expect(world.database.count("kp_search_docs", `page_id = '${pageUuid(page)}'`)).toBe(0);
    expect(world.database.count("kp_links", `source_page_id = '${pageUuid(page)}'`)).toBe(0);
  });

  test("GET doc's rebuild writes links a page has not had since before KS-1", async () => {
    const target = await createPage("Target");
    const page = await createPage("Old");
    await append(page, [{ type: "paragraph", content: [{ type: "link", href: `https://app.example/w/x/p/${target}`, content: "see" }] }]);
    // As the migration left an old page: a search row, links_seq 0, no links.
    world.database.db.prepare(`UPDATE kp_search_docs SET links_seq = 0 WHERE page_id = ?`).run(pageUuid(page));
    world.database.db.prepare(`DELETE FROM kp_links WHERE source_page_id = ?`).run(pageUuid(page));
    const got = await world.call("GET", `/pages/${page}/doc`);
    const state = fromBase64(got.body.data.state as string);
    const executor = executorFor(world.database);
    expect(await rebuildLinksIfBehind(executor, ORG_A, pageUuid(page), got.body.data.seq as number, state)).toBe(true);
    expect(links(page)).toEqual([{ target: pageUuid(target) }]);
    // Up to date now: a second look does nothing.
    expect(await rebuildLinksIfBehind(executor, ORG_A, pageUuid(page), got.body.data.seq as number, state)).toBe(false);
    // The fragment is untouched by the rebuild.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    expect(doc.getXmlFragment(PAGE_DOC_FRAGMENT).length).toBeGreaterThan(0);
  });

  test("a new page is found by its title before anything is written in it", async () => {
    const page = await createPage("Pangolin notes");
    expect(match("title:pangolin")).toEqual([pageUuid(page)]);
  });

  test("a rebuild from an older document writes nothing over a newer merge's links", async () => {
    const target = await createPage("Target");
    const page = await createPage("Racing");
    await append(page, [{ type: "paragraph", content: "first" }]);
    const old = await world.call("GET", `/pages/${page}/doc`);
    const oldSeq = old.body.data.seq as number;
    const oldState = fromBase64(old.body.data.state as string);
    // A merge moves the document on, with a link.
    await append(page, [{ type: "paragraph", content: [{ type: "pageLink", props: { pageId: target } }] }]);
    expect(links(page)).toEqual([{ target: pageUuid(target) }]);
    world.database.db.prepare(`UPDATE kp_search_docs SET links_seq = 0 WHERE page_id = ?`).run(pageUuid(page));
    // The rebuild from the older document is refused as a whole.
    expect(await rebuildLinksIfBehind(executorFor(world.database), ORG_A, pageUuid(page), oldSeq, oldState)).toBe(false);
    expect(links(page)).toEqual([{ target: pageUuid(target) }]);
    const seq = world.database.db.prepare(`SELECT links_seq FROM kp_search_docs WHERE page_id = ?`).get(pageUuid(page)) as { links_seq: number };
    expect(seq.links_seq).toBe(0);
  });
});
