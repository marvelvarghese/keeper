// KC-8: kp_mentions follows the document — rebuilt with kp_blocks on every
// merge from the projection, and gone with the page when it is purged.

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { BLOCKS_SCHEMA_VERSION } from "@saas/blocks/schema";
import { getEditor } from "@pages-worker/doc/editor";
import { createWorld, fromBase64, toBase64, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const ADA = "usr_22222222222222222222222222222222";

async function createPage(title = "Plan"): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title } });
  return res.body.data.page.id as string;
}

async function write(page: string, blocks: unknown[]): Promise<void> {
  const got = await world.call("GET", `/pages/${page}/doc`);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(got.body.data.state as string));
  const before = Y.encodeStateVector(doc);
  (await getEditor()).blocksToYXmlFragment(blocks, doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  const res = await world.call("POST", `/pages/${page}/doc`, {
    body: { update: toBase64(Y.encodeStateAsUpdate(doc, before)), schemaVersion: BLOCKS_SCHEMA_VERSION },
  });
  expect(res.status).toBe(200);
}

function mentions(): Array<{ block_id: string; target_kind: string; target_id: string }> {
  return world.database.db
    .prepare("SELECT block_id, target_kind, target_id FROM kp_mentions ORDER BY target_kind, target_id")
    .all() as Array<{ block_id: string; target_kind: string; target_id: string }>;
}

test("a person mention and a page link are rows; editing them away removes them", async () => {
  const page = await createPage();
  const other = await createPage("Other");
  await write(page, [
    {
      id: "b1",
      type: "paragraph",
      content: ["Ask ", { type: "mention", props: { userId: ADA } }, " about ", { type: "pageLink", props: { pageId: other } }],
    },
  ]);
  expect(mentions()).toEqual([
    { block_id: "b1", target_kind: "page", target_id: other },
    { block_id: "b1", target_kind: "user", target_id: ADA },
  ]);
  const content = await world.call("GET", `/pages/${page}/content`);
  expect(JSON.stringify(content.body.data.blocks)).toContain(ADA);

  await write(page, [{ id: "b1", type: "paragraph", content: "Nobody now" }]);
  expect(mentions()).toEqual([]);
});

test("a purged page takes its mentions and comments with it", async () => {
  const page = await createPage();
  await write(page, [{ id: "b1", type: "paragraph", content: [{ type: "mention", props: { userId: ADA } }] }]);
  await world.call("POST", `/pages/${page}/comments`, { body: { blockId: "b1", body: "x" } });
  expect(mentions()).toHaveLength(1);
  await world.call("DELETE", `/pages/${page}`);
  const purged = await world.call("DELETE", `/pages/${page}?permanent=true`);
  expect([200, 204]).toContain(purged.status);
  expect(mentions()).toEqual([]);
  expect(world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_comments").get()).toEqual({ n: 0 });
});
