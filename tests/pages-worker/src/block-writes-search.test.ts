import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import {
  createWorld,
  fromBase64,
  OWNER,
  toBase64,
  type World,
} from "./harness.js";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createPage(body: Record<string, unknown> = {}): Promise<string> {
  const res = await world.call("POST", "/pages", { body, actor: OWNER });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

describe("KM-3: block-level writes, content read, and title search", () => {
  it("appends blocks at end and after afterBlockId, replaces one block keeping children, and deletes one block", async () => {
    const pageId = await createPage({ title: "Blocks Page" });

    // Append two blocks at the end.
    const a1 = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: {
        blocks: [
          {
            type: "paragraph",
            content: "First",
            children: [{ type: "paragraph", content: "Nested child" }],
          },
          { type: "paragraph", content: "Third" },
        ],
      },
    });
    expect(a1.status).toBe(201);
    const [firstId, thirdId] = a1.body.data.blockIds as string[];
    expect(firstId).toBeTruthy();
    expect(thirdId).toBeTruthy();

    // Append after firstId.
    const a2 = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: {
        afterBlockId: firstId,
        blocks: [{ type: "heading", props: { level: 2 }, content: "Second" }],
      },
    });
    expect(a2.status).toBe(201);
    const [secondId] = a2.body.data.blockIds as string[];

    // Unknown afterBlockId -> 404 block_not_found.
    const badAfter = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { afterBlockId: "no-such-block", blocks: [{ type: "paragraph", content: "x" }] },
    });
    expect(badAfter.status).toBe(404);
    expect(badAfter.body.error?.code).toBe("block_not_found");

    // PATCH firstId without `children` keeps its nested child intact.
    const patched = await world.call("PATCH", `/pages/${pageId}/blocks/${firstId}`, {
      body: { block: { type: "callout", props: { emoji: "🔥" }, content: "First Updated" } },
    });
    expect(patched.status).toBe(200);

    const content1 = await world.call("GET", `/pages/${pageId}/content`);
    expect(content1.status).toBe(200);
    const blocks1 = content1.body.data.blocks as Array<{
      id: string;
      type: string;
      content: Array<{ text?: string }>;
      children: Array<{ content: Array<{ text?: string }> }>;
    }>;
    const firstBlock = blocks1.find((b) => b.id === firstId)!;
    expect(firstBlock.type).toBe("callout");
    expect(firstBlock.content[0]?.text).toBe("First Updated");
    expect(firstBlock.children).toHaveLength(1);
    expect(firstBlock.children[0]?.content[0]?.text).toBe("Nested child");

    // Verify order: seeded empty paragraph, firstId, secondId, thirdId.
    const ids = blocks1.map((b) => b.id);
    expect(ids.indexOf(firstId!)).toBeLessThan(ids.indexOf(secondId!));
    expect(ids.indexOf(secondId!)).toBeLessThan(ids.indexOf(thirdId!));

    // DELETE secondId removes only secondId.
    const del = await world.call("DELETE", `/pages/${pageId}/blocks/${secondId}`);
    expect(del.status).toBe(200);

    const content2 = await world.call("GET", `/pages/${pageId}/content`);
    const ids2 = (content2.body.data.blocks as Array<{ id: string }>).map((b) => b.id);
    expect(ids2).not.toContain(secondId);
    expect(ids2).toContain(firstId);
    expect(ids2).toContain(thirdId);

    // Unknown blockId on PATCH and DELETE -> 404 block_not_found.
    const badPatch = await world.call("PATCH", `/pages/${pageId}/blocks/missing`, {
      body: { block: { type: "paragraph", content: "x" } },
    });
    expect(badPatch.status).toBe(404);
    expect(badPatch.body.error?.code).toBe("block_not_found");

    const badDel = await world.call("DELETE", `/pages/${pageId}/blocks/missing`);
    expect(badDel.status).toBe(404);
    expect(badDel.body.error?.code).toBe("block_not_found");
  });

  it("merges a PATCH on block A with a concurrent Yjs edit on block B without losing either", async () => {
    const pageId = await createPage({ title: "Concurrent" });
    const app = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: {
        blocks: [
          { type: "paragraph", content: "Alpha" },
          { type: "paragraph", content: "Beta" },
        ],
      },
    });
    const [blockA, blockB] = app.body.data.blockIds as string[];

    // Simulate a browser tab loading the doc before the agent edits blockA.
    const snap = await world.call("GET", `/pages/${pageId}/doc`);
    const browserDoc = new Y.Doc();
    Y.applyUpdate(browserDoc, fromBase64(snap.body.data.state as string));
    const browserBefore = Y.encodeStateVector(browserDoc);

    // Browser types into blockB while agent patches blockA.
    const group = browserDoc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
    for (const node of group.toArray()) {
      if (node instanceof Y.XmlElement && node.getAttribute("id") === blockB) {
        const para = node.get(0) as Y.XmlElement;
        const txt = para.get(0) as Y.XmlText;
        txt.insert(txt.length, " + human");
      }
    }
    const browserUpdate = toBase64(Y.encodeStateAsUpdate(browserDoc, browserBefore));

    // Agent patches blockA first.
    const agentPatch = await world.call("PATCH", `/pages/${pageId}/blocks/${blockA}`, {
      body: { block: { type: "paragraph", content: "Alpha + agent" } },
    });
    expect(agentPatch.status).toBe(200);

    // Browser pushes its concurrent update to blockB.
    const browserMerge = await world.call("POST", `/pages/${pageId}/doc`, {
      body: { update: browserUpdate },
    });
    expect(browserMerge.status).toBe(200);

    // Both edits survived!
    const content = await world.call("GET", `/pages/${pageId}/content`);
    const blocks = content.body.data.blocks as Array<{ id: string; content: Array<{ text?: string }> }>;
    expect(blocks.find((b) => b.id === blockA)?.content[0]?.text).toBe("Alpha + agent");
    expect(blocks.find((b) => b.id === blockB)?.content[0]?.text).toBe("Beta + human");
  });

  it("leaves unknown block types untouched across GET content, POST, PATCH, and DELETE", async () => {
    const pageId = await createPage({ title: "Unknown Preservation" });
    const added = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "Editable" }] },
    });
    const [editableId] = added.body.data.blockIds as string[];

    // Inject an unknown block type directly into the Yjs doc.
    const snap = await world.call("GET", `/pages/${pageId}/doc`);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fromBase64(snap.body.data.state as string));
    const before = Y.encodeStateVector(doc);
    const group = doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
    const unknownContainer = new Y.XmlElement("blockContainer");
    unknownContainer.setAttribute("id", "unk_block_1");
    const futureEl = new Y.XmlElement("futurewidget");
    futureEl.setAttribute("data-custom", "preserve-me");
    const futureText = new Y.XmlText();
    futureText.insert(0, "future payload");
    futureEl.insert(0, [futureText]);
    unknownContainer.insert(0, [futureEl]);
    group.insert(group.length, [unknownContainer]);
    const injectRes = await world.call("POST", `/pages/${pageId}/doc`, {
      body: { update: toBase64(Y.encodeStateAsUpdate(doc, before)) },
    });
    expect(injectRes.status).toBe(200);

    const assertUnknownIntact = async () => {
      const current = await world.call("GET", `/pages/${pageId}/doc`);
      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, fromBase64(current.body.data.state as string));
      const root = checkDoc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
      const found = root
        .toArray()
        .find((n): n is Y.XmlElement => n instanceof Y.XmlElement && n.getAttribute("id") === "unk_block_1");
      expect(found).toBeDefined();
      const inner = found!.get(0) as Y.XmlElement;
      expect(inner.nodeName).toBe("futurewidget");
      expect(inner.getAttribute("data-custom")).toBe("preserve-me");
      expect((inner.get(0) as Y.XmlText).toString()).toBe("future payload");
    };

    // GET /content reads from a copy -> stored doc untouched.
    expect((await world.call("GET", `/pages/${pageId}/content`)).status).toBe(200);
    await assertUnknownIntact();

    // POST /blocks -> unknown untouched.
    const app2 = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "Appended" }] },
    });
    expect(app2.status).toBe(201);
    await assertUnknownIntact();

    // PATCH another block -> unknown untouched.
    expect(
      (
        await world.call("PATCH", `/pages/${pageId}/blocks/${editableId}`, {
          body: { block: { type: "paragraph", content: "Changed" } },
        })
      ).status,
    ).toBe(200);
    await assertUnknownIntact();

    // DELETE another block -> unknown untouched.
    expect((await world.call("DELETE", `/pages/${pageId}/blocks/${editableId}`)).status).toBe(200);
    await assertUnknownIntact();
  });

  it("searches page titles with ?q=, caps limit at 20, escapes LIKE wildcards, and confines agents", async () => {
    const root = await createPage({ title: "Project Alpha" });
    const inside = await createPage({ title: "Alpha Notes 100%", parentId: root });
    const outside = await createPage({ title: "Alpha Outside" });
    const trashed = await createPage({ title: "Alpha Trashed", parentId: root });
    await world.call("DELETE", `/pages/${trashed}`);

    // Workspace-wide search finds live matches (case-insensitive), excludes trashed.
    const all = await world.call("GET", "/pages?q=alpha");
    expect(all.status).toBe(200);
    const allIds = (all.body.data.pages as Array<{ id: string }>).map((p) => p.id);
    expect(allIds).toContain(root);
    expect(allIds).toContain(inside);
    expect(allIds).toContain(outside);
    expect(allIds).not.toContain(trashed);

    // Escapes `%` wildcard: searching `100%` matches only `Alpha Notes 100%`.
    const pct = await world.call("GET", "/pages?q=100%25");
    expect(pct.status).toBe(200);
    expect((pct.body.data.pages as Array<{ id: string }>).map((p) => p.id)).toEqual([inside]);

    // Limit > 20 or q > 200 chars -> 422 validation error.
    expect((await world.call("GET", "/pages?q=alpha&limit=21")).status).toBe(422);
    expect((await world.call("GET", `/pages?q=${"a".repeat(201)}`)).status).toBe(422);

    // Over-deep block nesting -> 422 validation error.
    let deep: Record<string, unknown> = { type: "paragraph", content: "leaf" };
    for (let i = 0; i < 25; i++) deep = { type: "paragraph", content: "n", children: [deep] };
    expect((await world.call("POST", `/pages/${root}/blocks`, { body: { blocks: [deep] } })).status).toBe(422);

    // Confined agent search returns only matches inside its rootPageId tree.
    const connRes = await world.call("POST", "/agent-connections", {
      body: { name: "Searcher", access: "read", rootPageId: root },
    });
    const connId = connRes.body.data.connection.id as string;
    const confined = await world.call("GET", "/pages?q=alpha", {
      headers: { "x-agent-connection-id": connId },
    });
    expect(confined.status).toBe(200);
    const confinedIds = (confined.body.data.pages as Array<{ id: string }>).map((p) => p.id);
    expect(confinedIds).toContain(root);
    expect(confinedIds).toContain(inside);
    expect(confinedIds).not.toContain(outside);
    expect(confinedIds).not.toContain(trashed);
  });
});
