import { BLOCKS_SCHEMA_VERSION } from "@saas/blocks/schema";
import { createDocSyncClient, type DocSyncPages } from "@web-console-next/lib/doc-sync";
import { loadSeededDoc } from "@web-console-next/lib/doc-seed";
import {
  APP_SCHEMA_VERSION,
  SCHEMA_TOO_NEW_MESSAGE,
  isDocTooNewForApp,
} from "@web-console-next/lib/schema-version";

// KB-1: the app knows its editor schema version, sends it with every save
// and pull, and opens a page written by a newer version read-only.

describe("the app's schema version", () => {
  it("is the version of the shared schema it was built with", () => {
    expect(APP_SCHEMA_VERSION).toBe(BLOCKS_SCHEMA_VERSION);
  });

  it("says what to do in one line", () => {
    expect(SCHEMA_TOO_NEW_MESSAGE).toBe("This page was edited with a newer version of Keeper. Reload to edit.");
  });
});

describe("isDocTooNewForApp", () => {
  it("is true only when the document's version is above the app's", () => {
    expect(isDocTooNewForApp(1, 1)).toBe(false);
    expect(isDocTooNewForApp(2, 1)).toBe(true);
    expect(isDocTooNewForApp(1, 2)).toBe(false);
    expect(isDocTooNewForApp(3, 3)).toBe(false);
  });

  it("takes a document with no version (a server from before KB-1) as version 1", () => {
    expect(isDocTooNewForApp(undefined, 1)).toBe(false);
    expect(isDocTooNewForApp(null, 1)).toBe(false);
    expect(isDocTooNewForApp(Number.NaN, 1)).toBe(false);
  });

  it("defaults to this app's version", () => {
    expect(isDocTooNewForApp(APP_SCHEMA_VERSION)).toBe(false);
    expect(isDocTooNewForApp(APP_SCHEMA_VERSION + 1)).toBe(true);
  });
});

describe("createDocSyncClient", () => {
  function fakePages() {
    const calls: Array<{ op: string; args: unknown[] }> = [];
    const answer = { seq: 1, update: new Uint8Array([0, 0]) };
    const pages: DocSyncPages = {
      saveDoc: async (...args) => {
        calls.push({ op: "save", args });
        return answer;
      },
      pullDoc: async (...args) => {
        calls.push({ op: "pull", args });
        return answer;
      },
    };
    return { pages, calls };
  }

  it("names the app's schema version on every save and pull", async () => {
    const { pages, calls } = fakePages();
    const client = createDocSyncClient(pages, "org_1", "pg_1", 4);
    const update = new Uint8Array([1]);
    const stateVector = new Uint8Array([2]);

    await client.save({ update, stateVector });
    await client.save({ update, stateVector }, { keepalive: true });
    await client.pull(stateVector);

    expect(calls).toEqual([
      { op: "save", args: ["org_1", "pg_1", { update, stateVector, schemaVersion: 4 }, {}] },
      { op: "save", args: ["org_1", "pg_1", { update, stateVector, schemaVersion: 4 }, { keepalive: true }] },
      { op: "pull", args: ["org_1", "pg_1", stateVector, {}, 4] },
    ]);
  });
});

describe("loading a page written by a newer app", () => {
  it("hands back the document's version, so the editor can open read-only", async () => {
    const doc = await loadSeededDoc(
      {
        getDoc: async () => ({ state: new Uint8Array([0, 0]), seq: 3, schemaVersion: APP_SCHEMA_VERSION + 1 }),
        seed: async () => ({ seq: 1 }),
      },
      "org_1",
      "pg_1",
    );
    expect(isDocTooNewForApp(doc.schemaVersion)).toBe(true);
  });
});
