import { loadSeededDoc, type DocSeedClient } from "@/lib/doc-seed";

describe("loadSeededDoc", () => {
  it("returns the document immediately when seq > 0 without calling seed", async () => {
    const state = new Uint8Array([1, 2, 3]);
    let getCalls = 0;
    let seedCalls = 0;
    const pages: DocSeedClient = {
      getDoc: async () => {
        getCalls += 1;
        return { state, seq: 4 };
      },
      seed: async () => {
        seedCalls += 1;
        return { seq: 1 };
      },
    };

    const res = await loadSeededDoc(pages, "org_1", "pg_1");
    expect(res).toEqual({ state, seq: 4 });
    expect(getCalls).toBe(1);
    expect(seedCalls).toBe(0);
  });

  it("seeds and reloads when seq === 0", async () => {
    const seededState = new Uint8Array([9, 8, 7]);
    let getCalls = 0;
    const seedArgs: Array<[string, string]> = [];
    const pages: DocSeedClient = {
      getDoc: async () => {
        getCalls += 1;
        return getCalls === 1
          ? { state: new Uint8Array([0, 0]), seq: 0 }
          : { state: seededState, seq: 1 };
      },
      seed: async (orgId, pageId) => {
        seedArgs.push([orgId, pageId]);
        return { seq: 1 };
      },
    };

    const res = await loadSeededDoc(pages, "org_1", "pg_1");
    expect(res).toEqual({ state: seededState, seq: 1 });
    expect(seedArgs).toEqual([["org_1", "pg_1"]]);
    expect(getCalls).toBe(2);
  });

  it("throws when seed fails so the editor never mounts on an unseeded doc", async () => {
    let getCalls = 0;
    const pages: DocSeedClient = {
      getDoc: async () => {
        getCalls += 1;
        return { state: new Uint8Array([0, 0]), seq: 0 };
      },
      seed: async () => {
        throw new Error("seed failed");
      },
    };

    await expect(loadSeededDoc(pages, "org_1", "pg_1")).rejects.toThrow("seed failed");
    expect(getCalls).toBe(1);
  });

  it("throws if the reloaded document is still at seq 0", async () => {
    const pages: DocSeedClient = {
      getDoc: async () => ({ state: new Uint8Array([0, 0]), seq: 0 }),
      seed: async () => ({ seq: 1 }),
    };

    await expect(loadSeededDoc(pages, "org_1", "pg_1")).rejects.toThrow(/unseeded/i);
  });
});
