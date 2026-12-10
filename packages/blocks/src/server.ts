import {
  BlockNoteSchema,
  createBlockSpec,
  createInlineContentSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
} from "@blocknote/core";
import {
  BOOKMARK_BLOCK_CONFIG,
  CALLOUT_BLOCK_CONFIG,
  PAGE_LINK_INLINE_CONFIG,
  type KeeperBlockType,
  type KeeperInlineType,
} from "./schema.js";

// Stub renderers: the server editor only converts Yjs ↔ blocks and never
// renders to a DOM.
const stubRender = () => ({ dom: null as never });

const calloutServerSpec = createBlockSpec(CALLOUT_BLOCK_CONFIG, {
  render: stubRender,
});

const bookmarkServerSpec = createBlockSpec(BOOKMARK_BLOCK_CONFIG, {
  render: stubRender,
});

const pageLinkServerSpec = createInlineContentSpec(PAGE_LINK_INLINE_CONFIG, {
  render: stubRender,
});

// Compile-time exhaustiveness check against KEEPER_BLOCK_TYPES / KEEPER_INLINE_TYPES.
const _allBlockSpecs = {
  ...defaultBlockSpecs,
  callout: calloutServerSpec(),
  bookmark: bookmarkServerSpec(),
} satisfies Record<KeeperBlockType, unknown>;

const _allInlineSpecs = {
  ...defaultInlineContentSpecs,
  pageLink: pageLinkServerSpec,
} satisfies Record<KeeperInlineType, unknown>;

void _allBlockSpecs;
void _allInlineSpecs;

export const keeperServerSchema = BlockNoteSchema.create().extend({
  blockSpecs: {
    callout: calloutServerSpec(),
    bookmark: bookmarkServerSpec(),
  },
  inlineContentSpecs: {
    pageLink: pageLinkServerSpec,
  },
});

export type KeeperServerSchema = typeof keeperServerSchema;
