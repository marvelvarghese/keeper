import {
  createSyncedDocSyncClient,
  isSyncedId,
  syncedClipboardText,
  syncedIdFromPaste,
  syncedLabel,
  unsyncedBlocks,
} from "@/lib/synced";

const ID = "syn_0123456789abcdef0123456789abcdef";

describe("lib/synced (KB-4)", () => {
  it("knows a synced id", () => {
    expect(isSyncedId(ID)).toBe(true);
    expect(isSyncedId("syn_x")).toBe(false);
    expect(isSyncedId("pg_0123456789abcdef0123456789abcdef")).toBe(false);
  });

  it("round-trips Copy and sync through the clipboard, and nothing else is taken for it", () => {
    expect(syncedIdFromPaste(syncedClipboardText(ID))).toBe(ID);
    expect(syncedIdFromPaste(`<!-- synced ${ID} -->`)).toBe(ID);
    expect(syncedIdFromPaste(`text <!-- synced ${ID} -->`)).toBeNull();
    expect(syncedIdFromPaste(`<!-- synced ${ID} -->\n\nShared\n\n<!-- /synced -->`)).toBeNull();
    expect(syncedIdFromPaste("<!-- synced syn_nope -->")).toBeNull();
    expect(syncedIdFromPaste(null)).toBeNull();
  });

  it("labels by how many pages show it", () => {
    expect(syncedLabel(1)).toBe("Synced");
    expect(syncedLabel(3)).toBe("Synced · 3 pages");
  });

  it("saves and pulls through the synced routes with the app's schema version", async () => {
    const calls: unknown[] = [];
    const pages = {
      saveSyncedDoc: async (...args: unknown[]) => (calls.push(["save", ...args]), { seq: 2, update: new Uint8Array() }),
      pullSyncedDoc: async (...args: unknown[]) => (calls.push(["pull", ...args]), { seq: 2, update: new Uint8Array() }),
    };
    const client = createSyncedDocSyncClient(pages, "org_1", ID, 6);
    const u = new Uint8Array([1]);
    const sv = new Uint8Array([2]);
    await client.save({ update: u, stateVector: sv }, { keepalive: true });
    await client.pull(sv);
    expect(calls).toEqual([
      ["save", "org_1", ID, { update: u, stateVector: sv, schemaVersion: 6 }, { keepalive: true }],
      ["pull", "org_1", ID, sv, {}, 6],
    ]);
  });

  it("unsync gives the content as id-less ordinary blocks, never a synced block inside", () => {
    expect(
      unsyncedBlocks([
        { id: "a", type: "paragraph", content: "x", children: [{ id: "b", type: "paragraph", children: [] }] },
        { id: "c", type: "syncedBlock", props: { syncedId: ID }, children: [] },
      ]),
    ).toEqual([{ type: "paragraph", content: "x", children: [{ type: "paragraph", children: [] }] }]);
    expect(unsyncedBlocks([])).toEqual([{ type: "paragraph", children: [] }]);
  });
});
