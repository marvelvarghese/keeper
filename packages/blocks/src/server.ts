import {
  BlockNoteSchema,
  createBlockSpec,
  createCodeBlockSpec,
  createInlineContentSpec,
} from "@blocknote/core";
import {
  BOOKMARK_BLOCK_CONFIG,
  CALLOUT_BLOCK_CONFIG,
  CODE_BLOCK_DEFAULT_LANGUAGE,
  DATABASE_BLOCK_CONFIG,
  MENTION_INLINE_CONFIG,
  PAGE_LINK_INLINE_CONFIG,
  assertKeeperSchema,
  type KeeperCustomBlockType,
  type KeeperCustomInlineType,
} from "./schema.js";

// The server editor's schema: the declarations in ./schema.ts with stub
// renders. pages-worker only converts Yjs ↔ blocks and never renders to a DOM.
const stubRender = () => ({ dom: null as never });

const calloutServerSpec = createBlockSpec(CALLOUT_BLOCK_CONFIG, {
  render: stubRender,
});

const bookmarkServerSpec = createBlockSpec(BOOKMARK_BLOCK_CONFIG, {
  render: stubRender,
});

const databaseServerSpec = createBlockSpec(DATABASE_BLOCK_CONFIG, {
  render: stubRender,
});

const pageLinkServerSpec = createInlineContentSpec(PAGE_LINK_INLINE_CONFIG, {
  render: stubRender,
});

const mentionServerSpec = createInlineContentSpec(MENTION_INLINE_CONFIG, {
  render: stubRender,
});

// One spec per declared custom type: a missing or extra key fails typecheck.
const customBlockSpecs = {
  callout: calloutServerSpec(),
  bookmark: bookmarkServerSpec(),
  database: databaseServerSpec(),
} satisfies Record<KeeperCustomBlockType, unknown>;

const customInlineSpecs = {
  mention: mentionServerSpec,
  pageLink: pageLinkServerSpec,
} satisfies Record<KeeperCustomInlineType, unknown>;

// Checked against ./schema.ts when the module is evaluated: a schema that is
// not Keeper's throws here rather than converting a document wrongly.
export const keeperServerSchema = assertKeeperSchema(
  BlockNoteSchema.create().extend({
    blockSpecs: {
      // The app builds its code block with @blocknote/code-block's options
      // (highlighting, the language list); only the default language is part
      // of the schema, and it is the same here.
      codeBlock: createCodeBlockSpec({ defaultLanguage: CODE_BLOCK_DEFAULT_LANGUAGE }),
      ...customBlockSpecs,
    },
    inlineContentSpecs: customInlineSpecs,
  }),
  "server",
);

export type KeeperServerSchema = typeof keeperServerSchema;
