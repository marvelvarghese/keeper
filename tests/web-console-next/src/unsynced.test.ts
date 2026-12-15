import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { memoryOfflineStore, type UnsyncedEntry } from "@web-console-next/lib/offline-store";
import {
  UnsyncedList,
  docHasText,
  exportUnsynced,
  markdownFileName,
  reasonLabel,
  refusalReason,
  withTitle,
} from "@web-console-next/lib/unsynced";

// keeper-offline KN-4: edits the server refused are kept for export.

const err = (code: string, status: number) => Object.assign(new Error(code), { code, status });

function paragraphDoc(text: string): Y.Doc {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  doc.getXmlFragment(PAGE_DOC_FRAGMENT).insert(0, [group]);
  const container = new Y.XmlElement("blockContainer");
  group.insert(0, [container]);
  const paragraph = new Y.XmlElement("paragraph");
  container.insert(0, [paragraph]);
  const t = new Y.XmlText();
  paragraph.insert(0, [t]);
  if (text) t.insert(0, text);
  return doc;
}

describe("which refusals are kept", () => {
  it("keeps answers about the page, not transient ones", () => {
    expect(refusalReason(err("forbidden", 403))).toBe("forbidden");
    expect(refusalReason(err("not_found", 404))).toBe("not_found");
    expect(refusalReason(err("page_in_trash", 409))).toBe("trashed");
    expect(refusalReason(err("schema_too_new", 409))).toBe("schema");
    expect(refusalReason(err("doc_too_large", 413))).toBe("too_large");
    for (const transient of [err("rate_limited", 429), err("unavailable", 503), err("conflict", 409), err("unauthenticated", 401)]) {
      expect(refusalReason(transient)).toBeNull();
    }
    expect(refusalReason(new TypeError("Failed to fetch"))).toBeNull();
    expect(reasonLabel("forbidden")).toMatch(/access/);
  });

  it("tells a document with text from an empty one", () => {
    expect(docHasText(new Y.Doc())).toBe(false);
    expect(docHasText(paragraphDoc(""))).toBe(false);
    expect(docHasText(paragraphDoc("   "))).toBe(false);
    expect(docHasText(paragraphDoc("Trip plan"))).toBe(true);
  });
});

describe("the unsynced list", () => {
  it("adds, survives a reload, resolves and discards", async () => {
    const store = memoryOfflineStore();
    const deletedDocs: string[] = [];
    let t = 1000;
    const list = new UnsyncedList(store, async (id) => void deletedDocs.push(id), () => t++);
    await list.load();
    const seen: Array<readonly UnsyncedEntry[]> = [];
    list.subscribe(() => seen.push(list.getSnapshot()));
    await list.add("pg_1", "Trip plan", "forbidden");
    await list.add("pg_2", "Day one", "create_refused");
    expect(list.getSnapshot().map((e) => e.pageId)).toEqual(["pg_2", "pg_1"]); // newest first
    expect(seen).toHaveLength(2);

    // Another tab, or the next session, reads the same entries.
    const again = new UnsyncedList(store, async () => undefined);
    await again.load();
    expect(again.getSnapshot().map((e) => e.pageId).sort()).toEqual(["pg_1", "pg_2"]);

    await list.resolved("pg_1");
    expect(list.has("pg_1")).toBe(false);
    expect(deletedDocs).toEqual([]); // resolved: the server has it, the copy stays as the page's copy

    await list.discard("pg_2");
    expect(deletedDocs).toEqual(["pg_2"]);
    expect(list.getSnapshot()).toEqual([]);
    expect(await store.listUnsynced()).toEqual([]);
  });
});

describe("Export as Markdown", () => {
  it("opens the device copy, converts it, saves a file named for the page, and closes it", async () => {
    const doc = paragraphDoc("Hello");
    const calls: string[] = [];
    const saved: Array<[string, string]> = [];
    const name = await exportUnsynced(
      { pageId: "pg_1", title: "Trip / plan: day 1", reason: "forbidden", at: 0 },
      {
        openDoc: async (pageId) => {
          calls.push(`open ${pageId}`);
          return { doc, close: async () => void calls.push("close") };
        },
        toMarkdown: async (d) => {
          calls.push("convert");
          expect(d).toBe(doc);
          return "Hello\n";
        },
        save: (fileName, text) => void saved.push([fileName, text]),
      },
    );
    expect(name).toBe("Trip plan day 1.md");
    expect(saved).toEqual([["Trip plan day 1.md", "# Trip / plan: day 1\n\nHello\n"]]);
    expect(calls).toEqual(["open pg_1", "convert", "close"]);
  });

  it("closes the copy when the conversion fails", async () => {
    let closed = false;
    await expect(
      exportUnsynced(
        { pageId: "pg_1", title: "", reason: "not_found", at: 0 },
        {
          openDoc: async () => ({ doc: new Y.Doc(), close: async () => void (closed = true) }),
          toMarkdown: async () => {
            throw new Error("no DOM");
          },
          save: () => undefined,
        },
      ),
    ).rejects.toThrow("no DOM");
    expect(closed).toBe(true);
  });

  it("names files safely", () => {
    expect(markdownFileName("")).toBe("Untitled.md");
    expect(markdownFileName('a<b>c:"d"')).toBe("a b c d.md");
    expect(markdownFileName("x".repeat(300))).toHaveLength(103);
    expect(withTitle("", "body")).toBe("body\n");
  });
});
