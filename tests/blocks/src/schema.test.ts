import {
  BOOKMARK_BLOCK_CONFIG,
  CALLOUT_BLOCK_CONFIG,
  KEEPER_BLOCK_TYPES,
  KEEPER_INLINE_TYPES,
  PAGE_LINK_INLINE_CONFIG,
} from "@saas/blocks/schema";
import { keeperServerSchema } from "@saas/blocks/server";

describe("@saas/blocks schema parity", () => {
  it("exports callout, bookmark and pageLink configs with expected defaults", () => {
    expect(CALLOUT_BLOCK_CONFIG.type).toBe("callout");
    expect(CALLOUT_BLOCK_CONFIG.content).toBe("inline");
    expect(CALLOUT_BLOCK_CONFIG.propSchema.emoji.default).toBe("💡");
    expect(CALLOUT_BLOCK_CONFIG.propSchema.backgroundColor.default).toBe("gray");

    expect(BOOKMARK_BLOCK_CONFIG.type).toBe("bookmark");
    expect(BOOKMARK_BLOCK_CONFIG.content).toBe("none");
    expect(Object.keys(BOOKMARK_BLOCK_CONFIG.propSchema).sort()).toEqual([
      "description",
      "siteName",
      "title",
      "url",
    ]);

    expect(PAGE_LINK_INLINE_CONFIG.type).toBe("pageLink");
    expect(PAGE_LINK_INLINE_CONFIG.content).toBe("none");
    expect(PAGE_LINK_INLINE_CONFIG.propSchema.pageId.default).toBe("");
  });

  it("matches keeperServerSchema block types exactly to KEEPER_BLOCK_TYPES", () => {
    const serverBlockTypes = Object.keys(keeperServerSchema.blockSpecs).sort();
    expect(serverBlockTypes).toEqual([...KEEPER_BLOCK_TYPES].sort());
  });

  it("matches keeperServerSchema inline types exactly to KEEPER_INLINE_TYPES", () => {
    const serverInlineTypes = Object.keys(keeperServerSchema.inlineContentSpecs).sort();
    expect(serverInlineTypes).toEqual([...KEEPER_INLINE_TYPES].sort());
  });
});
