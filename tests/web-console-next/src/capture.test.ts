import "fake-indexeddb/auto";
import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { seedBlockIdForPage, seedUpdateForPage } from "@saas/blocks/seed";
import {
  NOTE_TITLE_MAX,
  appendNoteToDoc,
  appendNoteToPage,
  noteDateLine,
  noteParts,
  noteWords,
  removeBlocksFromDoc,
  removeNoteFromPage,
  suggestPage,
  type PageNoteDeps,
} from "@web-console-next/lib/capture";
import { bindLocalDoc, localDocName } from "@web-console-next/lib/local-doc";

const USR = "usr_cap";
const ORG = "org_cap";
const PG = "pg_0123456789abcdef0123456789abcdef";

/** The top-level paragraphs of a page document, in order. */
function paragraphs(doc: Y.Doc): Array<{ id: string; text: string }> {
  const group = doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
  return group.toArray().map((b) => {
    const block = b as Y.XmlElement;
    const p = block.get(0) as Y.XmlElement;
    return { id: block.getAttribute("id") ?? "", text: p.toArray().map((t) => (t as Y.XmlText).toString()).join("") };
  });
}

function seeded(): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, seedUpdateForPage(PG));
  return doc;
}

/** A counter for block ids, so the tests can name them. */
function ids(prefix = "n"): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

describe("noteParts", () => {
  it("takes a short first line as the title and the rest as the text", () => {
    expect(noteParts("Shopping list\nmilk\neggs\n")).toEqual({ title: "Shopping list", lines: ["milk", "eggs"] });
    expect(noteParts("\n\nIdeas:\n\nfirst one")).toEqual({ title: "Ideas", lines: ["first one"] });
  });

  it("keeps every line of a one-paragraph note and titles it from its first clause", () => {
    const text = "Asha's idea: show the checklist progress as one line. Ask Tomás about phones.";
    expect(noteParts(text)).toEqual({ title: "Asha's idea", lines: [text] });
  });

  it("makes a single short line the title alone", () => {
    expect(noteParts("Call the bank")).toEqual({ title: "Call the bank", lines: [] });
    expect(noteParts("Call the bank.")).toEqual({ title: "Call the bank", lines: [] });
  });

  it("cuts a long first line at a word, and loses none of it from the text", () => {
    const long = `${"word ".repeat(40)}end`;
    const parts = noteParts(long);
    expect(parts.title.length).toBeLessThanOrEqual(NOTE_TITLE_MAX);
    expect(parts.title.endsWith("word")).toBe(true);
    expect(parts.lines).toEqual([long]);
  });

  it("is empty for an empty note", () => {
    expect(noteParts("  \n \n")).toEqual({ title: "", lines: [] });
  });
});

describe("suggestPage", () => {
  const pages = [
    { id: "pg_1", title: "Pricing notes" },
    { id: "pg_2", title: "Onboarding plan" },
    { id: "pg_3", title: "Brightwell account notes" },
    { id: "pg_4", title: "Team handbook" },
    { id: "pg_5", title: "" },
    { id: "pg_6", title: "Notes" },
  ];

  it("reads the telling words: no short or common ones, plurals folded", () => {
    expect(noteWords("The customers have plans for a new Pricing page")).toEqual(["customer", "pricing"]);
  });

  it("proposes the page whose title's words are in the note, and says which", () => {
    expect(suggestPage("ask about onboarding for the new hires", pages)).toEqual({ page: pages[1], matched: ["Onboarding"] });
    expect(suggestPage("Brightwell want the account moved", pages)).toEqual({
      page: pages[2],
      matched: ["Brightwell", "account"],
    });
  });

  it("prefers more matched words, then the title more fully matched, then the earlier page", () => {
    const two = [
      { id: "a", title: "Pricing" },
      { id: "b", title: "Pricing experiment results" },
    ];
    expect(suggestPage("pricing thoughts", two)?.page.id).toBe("a");
    expect(suggestPage("pricing experiment went well", two)?.page.id).toBe("b");
    const same = [
      { id: "x", title: "Hiring" },
      { id: "y", title: "Hiring" },
    ];
    expect(suggestPage("hiring", same)?.page.id).toBe("x");
  });

  it("proposes nothing when under half of a title is there, or nothing telling is", () => {
    expect(suggestPage("the handbook", [{ id: "h", title: "Team handbook for new engineers" }])).toBeNull();
    expect(suggestPage("some notes and a plan", pages)).toBeNull();
    expect(suggestPage("", pages)).toBeNull();
  });
});

describe("appendNoteToDoc", () => {
  it("adds the note after the last block, under the day's line once", () => {
    const doc = seeded();
    const group = doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
    // The page has some text: the seed paragraph is not empty.
    ((group.get(0) as Y.XmlElement).get(0) as Y.XmlElement).insert(0, [new Y.XmlText("Existing")]);

    const first = appendNoteToDoc(doc, ["one", "two"], { heading: "17 December 2026", newBlockId: ids("a") });
    expect(first).toEqual(["a-1", "a-2", "a-3"]);
    const second = appendNoteToDoc(doc, ["three"], { heading: "17 December 2026", newBlockId: ids("b") });
    expect(second).toEqual(["b-1"]);
    expect(paragraphs(doc).map((p) => p.text)).toEqual(["Existing", "17 December 2026", "one", "two", "three"]);
    // Every new paragraph carries the page's own paragraph attributes.
    const attrs = group.toArray().map((b) => JSON.stringify(((b as Y.XmlElement).get(0) as Y.XmlElement).getAttributes()));
    expect(new Set(attrs).size).toBe(1);
  });

  it("keeps a trailing empty paragraph last", () => {
    const doc = seeded();
    expect(appendNoteToDoc(doc, ["note"], { newBlockId: ids() })).toEqual(["n-1"]);
    expect(paragraphs(doc)).toEqual([
      { id: "n-1", text: "note" },
      { id: seedBlockIdForPage(PG), text: "" },
    ]);
  });

  it("gives an empty document (a blank page never opened) its blocks first", () => {
    const doc = new Y.Doc();
    expect(appendNoteToDoc(doc, ["note"], { newBlockId: ids() })).toEqual(["n-1"]);
    expect(paragraphs(doc).map((p) => p.text)).toEqual(["note"]);
  });

  it("writes nothing into a document that holds something other than a page's blocks", () => {
    const doc = new Y.Doc();
    doc.getXmlFragment(PAGE_DOC_FRAGMENT).insert(0, [new Y.XmlElement("paragraph")]);
    expect(appendNoteToDoc(doc, ["note"], { newBlockId: ids() })).toBeNull();
    expect(doc.getXmlFragment(PAGE_DOC_FRAGMENT).length).toBe(1);
  });

  it("merges into the server's document as one root, and comes out again", () => {
    const server = seeded();
    const device = seeded();
    const added = appendNoteToDoc(device, ["hello"], { newBlockId: ids() })!;
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device));
    expect(server.getXmlFragment(PAGE_DOC_FRAGMENT).length).toBe(1);
    expect(paragraphs(server).map((p) => p.text)).toEqual(["hello", ""]);
    expect(removeBlocksFromDoc(server, added)).toBe(1);
    expect(removeBlocksFromDoc(server, added)).toBe(0);
    expect(paragraphs(server).map((p) => p.text)).toEqual([""]);
  });
});

describe("noteDateLine", () => {
  it("writes the day out", () => {
    expect(noteDateLine(new Date(2026, 11, 17, 13, 20))).toBe("17 December 2026");
  });
});

/** A server holding one page's document. */
class FakeServer {
  readonly doc = seeded();
  loads = 0;
  saves = 0;
  failWith: unknown = null;
  load = async (): Promise<Uint8Array> => {
    if (this.failWith) throw this.failWith;
    this.loads++;
    return Y.encodeStateAsUpdate(this.doc);
  };
  save = async (_pageId: string, update: Uint8Array): Promise<{ seq: number; update: Uint8Array }> => {
    if (this.failWith) throw this.failWith;
    this.saves++;
    Y.applyUpdate(this.doc, update);
    return { seq: this.saves, update: new Uint8Array([0, 0]) };
  };
}

function depsFor(server: FakeServer, over: Partial<PageNoteDeps> = {}): PageNoteDeps & { unsent: string[] } {
  const unsent: string[] = [];
  return {
    userId: USR,
    orgId: ORG,
    load: server.load,
    save: server.save,
    markUnsent: (id) => unsent.push(id),
    online: () => true,
    newBlockId: ids("s"),
    unsent,
    ...over,
  };
}

/** Put the seed into the device's copy of `pageId`, as opening the page does. */
async function keepOnDevice(pageId: string): Promise<void> {
  const doc = new Y.Doc();
  const local = bindLocalDoc(localDocName(USR, ORG, pageId), doc);
  await local.whenSynced;
  Y.applyUpdate(doc, seedUpdateForPage(PG));
  await local.destroy();
  doc.destroy();
}

async function deviceParagraphs(pageId: string): Promise<string[]> {
  const doc = new Y.Doc();
  const local = bindLocalDoc(localDocName(USR, ORG, pageId), doc);
  await local.whenSynced;
  const out = paragraphs(doc).map((p) => p.text);
  await local.destroy();
  doc.destroy();
  return out;
}

describe("appendNoteToPage", () => {
  it("online: adds to the server's document and sends only the difference", async () => {
    const server = new FakeServer();
    const deps = depsFor(server);
    const result = await appendNoteToPage(deps, PG, ["an idea"], { heading: "17 December 2026" });
    expect(result).toEqual({ status: "sent", blockIds: ["s-1", "s-2"] });
    expect(paragraphs(server.doc).map((p) => p.text)).toEqual(["17 December 2026", "an idea", ""]);
    expect([server.loads, server.saves]).toEqual([1, 1]);
    expect(deps.unsent).toEqual([]);

    // Undo takes exactly those blocks out again.
    expect(await removeNoteFromPage(deps, PG, ["s-1", "s-2"])).toBe(true);
    expect(paragraphs(server.doc).map((p) => p.text)).toEqual([""]);
  });

  it("offline: adds to the device's copy and lists the page as unsent", async () => {
    const page = "pg_offline";
    await keepOnDevice(page);
    const server = new FakeServer();
    const deps = depsFor(server, { online: () => false });
    const result = await appendNoteToPage(deps, page, ["kept"]);
    expect(result).toEqual({ status: "kept", blockIds: ["s-1"] });
    expect(deps.unsent).toEqual([page]);
    expect(server.saves).toBe(0);
    expect(await deviceParagraphs(page)).toEqual(["kept", ""]);

    expect(await removeNoteFromPage(deps, page, ["s-1"])).toBe(true);
    expect(await deviceParagraphs(page)).toEqual([""]);
  });

  it("undo once back online takes out a note that only the device holds", async () => {
    const page = "pg_kept_then_online";
    await keepOnDevice(page);
    const server = new FakeServer();
    let online = false;
    const deps = depsFor(server, { online: () => online });
    const result = await appendNoteToPage(deps, page, ["kept"]);
    expect(result).toEqual({ status: "kept", blockIds: ["s-1"] });
    online = true;
    expect(await removeNoteFromPage(deps, page, ["s-1"])).toBe(true);
    expect(await deviceParagraphs(page)).toEqual([""]);
  });

  it("undo says so when neither the server nor the device held the note", async () => {
    const server = new FakeServer();
    const deps = depsFor(server);
    expect(await removeNoteFromPage(deps, PG, ["gone-1"])).toBe(false);
  });

  it("offline with no copy of the page: says so and writes nothing", async () => {
    const server = new FakeServer();
    const deps = depsFor(server, { online: () => false });
    expect(await appendNoteToPage(deps, "pg_never_opened", ["lost?"])).toEqual({ status: "unavailable" });
    expect(deps.unsent).toEqual([]);
  });

  it("falls back to the device when the server cannot be reached", async () => {
    const page = "pg_unreachable";
    await keepOnDevice(page);
    const server = new FakeServer();
    server.failWith = new TypeError("Failed to fetch");
    const deps = depsFor(server);
    expect(await appendNoteToPage(deps, page, ["later"])).toEqual({ status: "kept", blockIds: ["s-1"] });
    expect(deps.unsent).toEqual([page]);
  });

  it("throws what the server refused with, and keeps nothing", async () => {
    const page = "pg_refused";
    await keepOnDevice(page);
    const server = new FakeServer();
    server.failWith = Object.assign(new Error("Not found"), { code: "not_found", status: 404 });
    const deps = depsFor(server);
    await expect(appendNoteToPage(deps, page, ["no"])).rejects.toMatchObject({ code: "not_found" });
    expect(deps.unsent).toEqual([]);
    expect(await deviceParagraphs(page)).toEqual([""]);
  });
});
