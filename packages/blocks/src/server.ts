import {
  BlockNoteSchema,
  createBlockSpec,
  createCodeBlockSpec,
  createInlineContentSpec,
} from "@blocknote/core";
import {
  BOOKMARK_BLOCK_CONFIG,
  BUTTON_BLOCK_CONFIG,
  CALLOUT_BLOCK_CONFIG,
  CODE_BLOCK_DEFAULT_LANGUAGE,
  COLUMN_BLOCK_CONFIG,
  COLUMN_LIST_BLOCK_CONFIG,
  DATABASE_BLOCK_CONFIG,
  DATE_MENTION_INLINE_CONFIG,
  EMBED_BLOCK_CONFIG,
  EQUATION_BLOCK_CONFIG,
  INLINE_EQUATION_INLINE_CONFIG,
  SYNCED_BLOCK_CONFIG,
  TABLE_OF_CONTENTS_BLOCK_CONFIG,
  MENTION_INLINE_CONFIG,
  PAGE_LINK_INLINE_CONFIG,
  PIECE_BLOCK_CONFIG,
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

const buttonServerSpec = createBlockSpec(BUTTON_BLOCK_CONFIG, {
  render: stubRender,
});

const databaseServerSpec = createBlockSpec(DATABASE_BLOCK_CONFIG, {
  render: stubRender,
});

const pieceServerSpec = createBlockSpec(PIECE_BLOCK_CONFIG, {
  render: stubRender,
});

const equationServerSpec = createBlockSpec(EQUATION_BLOCK_CONFIG, {
  render: stubRender,
});

const dateMentionServerSpec = createInlineContentSpec(DATE_MENTION_INLINE_CONFIG, {
  render: stubRender,
});

const inlineEquationServerSpec = createInlineContentSpec(INLINE_EQUATION_INLINE_CONFIG, {
  render: stubRender,
});

const embedServerSpec = createBlockSpec(EMBED_BLOCK_CONFIG, {
  render: stubRender,
});

const syncedBlockServerSpec = createBlockSpec(SYNCED_BLOCK_CONFIG, {
  render: stubRender,
});

const tableOfContentsServerSpec = createBlockSpec(TABLE_OF_CONTENTS_BLOCK_CONFIG, {
  render: stubRender,
});

// A layout block draws only a frame (no `render`); never called here.
const stubFrame = () => ({ dom: null as never, slot: null as never });

const columnServerSpec = createBlockSpec(COLUMN_BLOCK_CONFIG, {
  renderFrame: stubFrame,
});

const columnListServerSpec = createBlockSpec(COLUMN_LIST_BLOCK_CONFIG, {
  renderFrame: stubFrame,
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
  button: buttonServerSpec(),
  database: databaseServerSpec(),
  embed: embedServerSpec(),
  equation: equationServerSpec(),
  piece: pieceServerSpec(),
  syncedBlock: syncedBlockServerSpec(),
  tableOfContents: tableOfContentsServerSpec(),
} satisfies Record<KeeperCustomBlockType, unknown>;

const customInlineSpecs = {
  dateMention: dateMentionServerSpec,
  inlineEquation: inlineEquationServerSpec,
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
      // KB-2: the app registers @blocknote/xl-multi-column's specs; the
      // server the same configs without that package (it imports React).
      column: columnServerSpec(),
      columnList: columnListServerSpec(),
    },
    inlineContentSpecs: customInlineSpecs,
  }),
  "server",
);

export type KeeperServerSchema = typeof keeperServerSchema;
