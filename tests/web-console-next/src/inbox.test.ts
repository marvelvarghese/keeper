// KC-9: the links an inbox item opens (lib/use-inbox.ts).

import { blockHash, parseBlockHash } from "@/lib/use-inbox";

describe("block links", () => {
  test("a mention opens the block; a comment or reply opens its thread", () => {
    expect(blockHash("4f1b2c3d-1111-4222-8333-944455556666", false)).toBe("#block-4f1b2c3d-1111-4222-8333-944455556666");
    expect(blockHash("seed-0123", true)).toBe("#thread-seed-0123");
    // KU-4: an automation's message is about the row, not a block of it.
    expect(blockHash("", false)).toBe("");
  });

  test("reads them back, and nothing else", () => {
    expect(parseBlockHash("#block-b1")).toEqual({ blockId: "b1", thread: false });
    expect(parseBlockHash("#thread-b%201")).toEqual({ blockId: "b 1", thread: true });
    expect(parseBlockHash("#t=01:20")).toBeNull();
    expect(parseBlockHash("#block-%E0%A4%A")).toBeNull();
    expect(parseBlockHash("")).toBeNull();
  });
});
