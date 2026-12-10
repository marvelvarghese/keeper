import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { getEditor } from "@pages-worker/doc/editor";
import { createWorld, fromBase64, toBase64, type World } from "./harness.js";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

describe("custom Keeper blocks in pages-worker (KF-4)", () => {
  it("merges callout, bookmark and pageLink and projects each into kp_blocks", async () => {
    const created = await world.call("POST", "/pages", { body: { title: "Custom blocks" } });
    expect(created.status).toBe(201);
    const pageId = created.body.data.page.id as string;

    // Start from the server-seeded document (never create a second root).
    const initial = await world.call("GET", `/pages/${pageId}/doc`);
    expect(initial.status).toBe(200);
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, fromBase64(initial.body.data.state as string));

    const editor = await getEditor();
    editor.blocksToYXmlFragment(
      [
        {
          type: "callout",
          props: { emoji: "🚀", backgroundColor: "blue" },
          content: ["Launch checklist"],
        },
        {
          type: "bookmark",
          props: {
            url: "https://example.com/docs",
            title: "Example Docs",
            description: "Documentation home",
            siteName: "Example",
          },
        },
        {
          type: "paragraph",
          content: [
            "See ",
            { type: "pageLink", props: { pageId: "pg_11111111111111111111111111111111" } },
            " and ",
            { type: "pageLink", props: { pageId: "pg_22222222222222222222222222222222" } },
          ],
        },
      ],
      ydoc.getXmlFragment(PAGE_DOC_FRAGMENT),
    );

    const mergeRes = await world.call("POST", `/pages/${pageId}/doc`, {
      body: { update: toBase64(Y.encodeStateAsUpdate(ydoc)) },
    });
    expect(mergeRes.status).toBe(200);

    const blocksRes = await world.call("GET", `/pages/${pageId}/blocks`);
    expect(blocksRes.status).toBe(200);
    const blocks = blocksRes.body.data.blocks as Array<{
      type: string;
      text: string;
      props: Record<string, unknown>;
    }>;

    const callout = blocks.find((b) => b.type === "callout");
    expect(callout).toBeDefined();
    expect(callout!.text).toBe("Launch checklist");
    expect(callout!.props.emoji).toBe("🚀");
    expect(callout!.props.backgroundColor).toBe("blue");

    const bookmark = blocks.find((b) => b.type === "bookmark");
    expect(bookmark).toBeDefined();
    expect(bookmark!.props.url).toBe("https://example.com/docs");
    expect(bookmark!.props.title).toBe("Example Docs");

    const paraWithLinks = blocks.find(
      (b) => b.type === "paragraph" && Array.isArray(b.props.pageLinks),
    );
    expect(paraWithLinks).toBeDefined();
    // pageLink writes nothing into text; its ids live in props.pageLinks
    expect(paraWithLinks!.text).toBe("See  and ");
    expect(paraWithLinks!.props.pageLinks).toEqual([
      "pg_11111111111111111111111111111111",
      "pg_22222222222222222222222222222222",
    ]);
  });
});
