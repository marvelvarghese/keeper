// Shared BlockNote block & inline content configs for Keeper.
//
// Plain data only — no React, no DOM — so both `pages-worker` (server editor)
// and `web-console-next` (browser editor) construct their schemas from the
// exact same definitions. A type missing on either side fails typecheck or
// `tests/blocks`.

export const CALLOUT_BLOCK_CONFIG = {
  type: "callout",
  propSchema: {
    textColor: { default: "default" },
    backgroundColor: { default: "gray" },
    emoji: { default: "💡" },
  },
  content: "inline",
} as const;

export const BOOKMARK_BLOCK_CONFIG = {
  type: "bookmark",
  propSchema: {
    url: { default: "" },
    title: { default: "" },
    description: { default: "" },
    siteName: { default: "" },
  },
  content: "none",
} as const;

export const PAGE_LINK_INLINE_CONFIG = {
  type: "pageLink",
  propSchema: {
    pageId: { default: "" },
  },
  content: "none",
} as const;

/** Complete list of block types a Keeper page may hold (sorted). */
export const KEEPER_BLOCK_TYPES = [
  "audio",
  "bookmark",
  "bulletListItem",
  "callout",
  "checkListItem",
  "codeBlock",
  "divider",
  "file",
  "heading",
  "image",
  "numberedListItem",
  "paragraph",
  "quote",
  "table",
  "toggleListItem",
  "video",
] as const;

export type KeeperBlockType = (typeof KEEPER_BLOCK_TYPES)[number];

/** Complete list of inline content types a Keeper page may hold (sorted). */
export const KEEPER_INLINE_TYPES = ["link", "pageLink", "text"] as const;

export type KeeperInlineType = (typeof KEEPER_INLINE_TYPES)[number];
