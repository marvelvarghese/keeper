import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";

// BlockNote's server editor is a lazily imported chunk. If that import fails,
// nothing is wrong with what the caller sent: the answer is 503, not 422.
//
// The editor module is replaced before anything that imports it is loaded, so
// this file has no static import of the harness (which loads the worker).

// The ESM mock registry; @types/jest does not declare it yet.
const esmJest = import.meta.jest as unknown as {
  unstable_mockModule(moduleName: string, factory: () => unknown): void;
};

beforeAll(() => {
  esmJest.unstable_mockModule("@pages-worker/doc/editor", () => ({
    getEditor: () => Promise.reject(new Error("the editor chunk failed to load")),
  }));
});

/** A real update of a page document, built by hand: no editor needed. */
function paragraphUpdate(text: string): Uint8Array {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", "hand-made");
  const paragraph = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  paragraph.insert(0, [content]);
  container.insert(0, [paragraph]);
  group.insert(0, [container]);
  doc.getXmlFragment(PAGE_DOC_FRAGMENT).insert(0, [group]);
  return Y.encodeStateAsUpdate(doc);
}

describe("when the editor cannot be loaded", () => {
  it("answers internal, not invalid_update: the update is not at fault", async () => {
    const { createWorld, executorFor, pageUuid, toBase64, ORG_A, OWNER } = await import("./harness");
    const { appendBlocksUpdate, mergeUpdate } = await import("@pages-worker/doc/merge");
    const world = createWorld();
    try {
      // Creating the page still works; only its seed (best effort) is missing.
      const created = await world.call("POST", "/pages", { body: { title: "No editor" } });
      expect(created.status).toBe(201);
      const page = created.body.data.page.id as string;
      expect(world.database.count("kp_page_docs")).toBe(0);

      const executor = executorFor(world.database);
      const merged = await mergeUpdate(executor, {
        orgId: ORG_A,
        pageId: pageUuid(page),
        update: paragraphUpdate("fine"),
        actor: OWNER,
      });
      expect(merged).toEqual({ ok: false, error: "internal" });

      const over = await world.call("POST", `/pages/${page}/doc`, {
        body: { update: toBase64(paragraphUpdate("fine")) },
      });
      expect(over.status).toBe(503);
      expect(over.body.error?.code).toBe("internal_error");

      const appended = await appendBlocksUpdate(executor, {
        orgId: ORG_A,
        pageId: pageUuid(page),
        blocks: [{ type: "paragraph", content: "x" }],
      });
      expect(appended).toEqual({ ok: false, error: "internal" });

      // Nothing was stored, and what does not need the editor still answers.
      expect(world.database.count("kp_page_docs")).toBe(0);
      expect((await world.call("GET", `/pages/${page}/doc`)).status).toBe(200);
      expect((await world.call("GET", `/pages/${page}/blocks`)).body.data).toEqual({ blocks: [], seq: 0 });
    } finally {
      world.close();
    }
  });
});
