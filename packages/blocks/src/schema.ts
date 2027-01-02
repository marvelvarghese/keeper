// Keeper's one editor schema, as plain data (KF-4, KB-1).
//
// Plain data and pure functions only — no BlockNote import, no React, no DOM —
// so pages-worker (the server editor), web-console-next (the browser editor)
// and tests in Node all read the same declarations. Both editors are built
// from what this module declares and are checked against it with
// `keeperSchemaMismatches`: the server in `./server.ts` and in
// `tests/pages-worker` (the parity test), the browser when its schema module
// is evaluated. A type in one editor and not the other is the hazard this
// guards: y-prosemirror DELETES, from the Yjs document it reads, any node its
// schema does not know.

/**
 * The version of this schema. A page's document records the highest version
 * that ever wrote it (`kp_page_docs.schema_version`), and pages-worker refuses
 * (409 `schema_too_new`) a save from an app whose version is lower, so an app
 * that does not know a newer block can never delete it.
 *
 * THE BUMP RULE: any change to the set or the shape of the schema bumps this
 * by one, in the same pull request — a block, inline content or style type
 * added, removed or renamed; a prop added, removed or renamed, or its default
 * or allowed values changed; a block's content kind changed. Changing only how
 * something renders does not. The parity test pins the shape each version
 * stands for (`tests/pages-worker/src/fixtures/schema-shape-v<N>.json`, from
 * `schemaShape`), so a shape change without a bump fails it.
 */
export const BLOCKS_SCHEMA_VERSION = 10;

// Version history: 1 — KB-1's schema. 2 — the `mention` inline type (KC-8).
// 3 — the `database` block (KD-10). 4 — `columnList`, `column` (xl-multi-column)
// and `tableOfContents` (KB-2). 5 — the `equation` block and the
// `inlineEquation` inline type (KB-3). 6 — the `syncedBlock` block (KB-4). 7 — the `embed` block (KB-5).
// 8 — the `button` block (KB-6). 9 — the `dateMention` inline type (KB-7).
// 10 — the `piece` block (KQ-2).

/** The language a new code block starts in, in both editors (BlockNote's default is "text"). */
export const CODE_BLOCK_DEFAULT_LANGUAGE = "javascript";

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

/**
 * A person mentioned in a page (keeper-collab KC-8): `@Name` in the text, the
 * member's public id in `userId`. A page mention is a `pageLink`.
 */
export const MENTION_INLINE_CONFIG = {
  type: "mention",
  propSchema: {
    userId: { default: "" },
  },
  content: "none",
} as const;

/**
 * An inline database (keeper-databases KD-10): the database page it shows and
 * the view it opens on. The database is a child page of the host page and
 * outlives the block.
 */
export const DATABASE_BLOCK_CONFIG = {
  type: "database",
  propSchema: {
    databaseId: { default: "" },
    viewId: { default: "" },
  },
  content: "none",
} as const;

/**
 * A live table of contents (KB-2): the page's headings, levels 1 to 3, as
 * links. No props and no content: the headings are already blocks.
 */
export const TABLE_OF_CONTENTS_BLOCK_CONFIG = {
  type: "tableOfContents",
  propSchema: {},
  content: "none",
} as const;

/**
 * A block equation (KB-3): LaTeX source, rendered with KaTeX in the app. Its
 * projection's text is the source, so search finds it.
 */
export const EQUATION_BLOCK_CONFIG = {
  type: "equation",
  propSchema: {
    latex: { default: "" },
  },
  content: "none",
} as const;

/**
 * A synced block (KB-4): a reference to a document of its own
 * (`syn_<32 hex>`), shown and edited the same on every page that holds it.
 * The block has no content in the page; its content is that document.
 */
export const SYNCED_BLOCK_CONFIG = {
  type: "syncedBlock",
  propSchema: {
    syncedId: { default: "" },
  },
  content: "none",
} as const;

/**
 * An embedded page from an allow-listed provider (KB-5): YouTube, Figma and
 * the rest of `./embeds.ts`. `url` is the link; `provider`, `embedUrl` and
 * `title` are what it resolved to, kept for readers without the app, never
 * trusted by it (the app frames what `url` derives to, see `frameUrlFor`).
 * `height` is the frame's in px, 0 for the provider's default.
 */
export const EMBED_BLOCK_CONFIG = {
  type: "embed",
  propSchema: {
    url: { default: "" },
    provider: { default: "" },
    embedUrl: { default: "" },
    height: { default: 0 },
    title: { default: "" },
  },
  content: "none",
} as const;

/**
 * A button (KB-6): a label, and the actions it runs as whoever clicks it,
 * as JSON text (`Action[]` of `@saas/contracts/actions`, at most 8 KB,
 * checked by `parseActions` before every run and on every server write).
 */
export const BUTTON_BLOCK_CONFIG = {
  type: "button",
  propSchema: {
    label: { default: "Button" },
    actions: { default: "" },
  },
  content: "none",
} as const;

/**
 * A piece of a page that works like an app (KQ-2): its kind, and its settings
 * as JSON text (`@saas/contracts/pieces`, at most 4 KB, checked by
 * `parsePiece` before it is drawn and on every server write). `kind` names no
 * allowed values here on purpose: a new kind changes no schema shape, so it
 * needs no bump, and an older app keeps the block though it can't draw it.
 */
export const PIECE_BLOCK_CONFIG = {
  type: "piece",
  propSchema: {
    kind: { default: "" },
    spec: { default: "" },
  },
  content: "none",
} as const;

/**
 * A date in a line of text (KB-7): `date` is `YYYY-MM-DD`, or an ISO
 * date-time with `includeTime`; `endDate` likewise or "". `reminder` is ""
 * or JSON `{ "id": "rem_<32 hex>", "offset": "at" | "5m" | "1h" | "1d" |
 * "2d" | "1w", "userId": "usr_…" }` (BlockNote props are scalars): the
 * person reminded, who must be the one who set it.
 */
export const DATE_MENTION_INLINE_CONFIG = {
  type: "dateMention",
  propSchema: {
    date: { default: "" },
    endDate: { default: "" },
    includeTime: { default: false },
    reminder: { default: "" },
  },
  content: "none",
} as const;

/** An equation inside a line of text (KB-3): `$…$` in Markdown. */
export const INLINE_EQUATION_INLINE_CONFIG = {
  type: "inlineEquation",
  propSchema: {
    latex: { default: "" },
  },
  content: "none",
} as const;

/**
 * The layout blocks of `@blocknote/xl-multi-column` (KB-2): a `columnList`
 * holds two or more `column`s, a `column` holds blocks (never another
 * `columnList`) and has a `width` ratio. The app registers that package's
 * own specs (with their renders, drop handling and resizing); the server,
 * which must stay free of React, registers these configs, which are that
 * package's (0.57.1). The parity test compares the two, ProseMirror content
 * expressions included, so a package upgrade that changes them fails it.
 */
export const COLUMN_BLOCK_CONFIG = {
  type: "column",
  propSchema: {
    width: { default: 1 },
  },
  content: "none",
  layoutOnly: true,
  placeable: "namedOnly",
  children: { allow: "blocks", exclude: ["columnList"] },
} as const;

export const COLUMN_LIST_BLOCK_CONFIG = {
  type: "columnList",
  propSchema: {},
  content: "none",
  layoutOnly: true,
  children: { allow: ["column"], min: 2 },
} as const;

/** The multi-column layout's block types (not Keeper's own: registered from xl-multi-column in the app). */
export const MULTI_COLUMN_BLOCK_CONFIGS = {
  column: COLUMN_BLOCK_CONFIG,
  columnList: COLUMN_LIST_BLOCK_CONFIG,
} as const;

/**
 * Keeper's own block types, keyed by type. Each editor registers exactly
 * these on top of BlockNote's defaults (with its own render).
 */
export const KEEPER_CUSTOM_BLOCK_CONFIGS = {
  bookmark: BOOKMARK_BLOCK_CONFIG,
  button: BUTTON_BLOCK_CONFIG,
  callout: CALLOUT_BLOCK_CONFIG,
  database: DATABASE_BLOCK_CONFIG,
  embed: EMBED_BLOCK_CONFIG,
  equation: EQUATION_BLOCK_CONFIG,
  piece: PIECE_BLOCK_CONFIG,
  syncedBlock: SYNCED_BLOCK_CONFIG,
  tableOfContents: TABLE_OF_CONTENTS_BLOCK_CONFIG,
} as const;

/** Keeper's own inline content types, keyed by type. */
export const KEEPER_CUSTOM_INLINE_CONFIGS = {
  dateMention: DATE_MENTION_INLINE_CONFIG,
  inlineEquation: INLINE_EQUATION_INLINE_CONFIG,
  mention: MENTION_INLINE_CONFIG,
  pageLink: PAGE_LINK_INLINE_CONFIG,
} as const;

export type KeeperCustomBlockType = keyof typeof KEEPER_CUSTOM_BLOCK_CONFIGS;
export type KeeperCustomInlineType = keyof typeof KEEPER_CUSTOM_INLINE_CONFIGS;

/**
 * Every block type a Keeper page may hold (sorted): BlockNote's defaults,
 * with `codeBlock` rebuilt with `CODE_BLOCK_DEFAULT_LANGUAGE`, plus
 * `KEEPER_CUSTOM_BLOCK_CONFIGS`. Mermaid diagrams (KB-8, KB-9) are code
 * blocks in the language `mermaid`, not a type of their own.
 */
export const KEEPER_BLOCK_TYPES = [
  "audio",
  "bookmark",
  "bulletListItem",
  "button",
  "callout",
  "checkListItem",
  "codeBlock",
  "column",
  "columnList",
  "database",
  "divider",
  "embed",
  "equation",
  "file",
  "heading",
  "image",
  "numberedListItem",
  "paragraph",
  "piece",
  "quote",
  "syncedBlock",
  "table",
  "tableOfContents",
  "toggleListItem",
  "video",
] as const;

export type KeeperBlockType = (typeof KEEPER_BLOCK_TYPES)[number];

/** Every inline content type a Keeper page may hold (sorted). */
export const KEEPER_INLINE_TYPES = ["dateMention", "inlineEquation", "link", "mention", "pageLink", "text"] as const;

export type KeeperInlineType = (typeof KEEPER_INLINE_TYPES)[number];

/** Every style (mark) a Keeper page may hold (sorted): BlockNote's defaults. */
export const KEEPER_STYLE_TYPES = [
  "backgroundColor",
  "bold",
  "code",
  "italic",
  "strike",
  "textColor",
  "underline",
] as const;

export type KeeperStyleType = (typeof KEEPER_STYLE_TYPES)[number];

// ── Checking an editor's schema ──────────────────────────────

/**
 * The part of a BlockNote schema (`BlockNoteSchema.create().extend(…)`) this
 * module reads, typed structurally so it needs no BlockNote import.
 */
type PropLike = { default?: unknown; values?: readonly unknown[]; optional?: boolean } | undefined;

export interface SchemaLike {
  blockSchema: Record<string, { propSchema: Record<string, PropLike>; content: string }>;
  inlineContentSchema: Record<string, unknown>;
  styleSchema: Record<string, unknown>;
}

/** The names, prop defaults and content kinds of a schema, in a stable JSON-able form. */
export interface SchemaShape {
  blocks: Record<
    string,
    { content: string; props: Record<string, { default: unknown; values: unknown[] | null; optional: boolean }> }
  >;
  inline: Record<string, { content: string; props: Record<string, { default: unknown }> } | "text" | "link">;
  /** Style name → its value kind (`boolean` or `string`). */
  styles: Record<string, string>;
}

function sortedKeys(obj: object): string[] {
  return Object.keys(obj).sort();
}

/** The shape of a schema: what `BLOCKS_SCHEMA_VERSION` stands for. */
export function schemaShape(schema: SchemaLike): SchemaShape {
  const blocks: SchemaShape["blocks"] = {};
  for (const type of sortedKeys(schema.blockSchema)) {
    const config = schema.blockSchema[type]!;
    const props: SchemaShape["blocks"][string]["props"] = {};
    for (const name of sortedKeys(config.propSchema)) {
      const prop = config.propSchema[name] ?? {};
      props[name] = {
        default: prop.default ?? null,
        values: prop.values ? [...prop.values] : null,
        optional: prop.optional === true,
      };
    }
    blocks[type] = { content: config.content, props };
  }
  const inline: SchemaShape["inline"] = {};
  for (const type of sortedKeys(schema.inlineContentSchema)) {
    const config = schema.inlineContentSchema[type];
    if (config === "text" || config === "link") {
      inline[type] = config;
      continue;
    }
    const c = (config ?? {}) as { content?: unknown; propSchema?: Record<string, { default?: unknown }> };
    const props: Record<string, { default: unknown }> = {};
    for (const name of sortedKeys(c.propSchema ?? {})) props[name] = { default: c.propSchema![name]!.default ?? null };
    inline[type] = { content: String(c.content ?? ""), props };
  }
  const styles: SchemaShape["styles"] = {};
  for (const type of sortedKeys(schema.styleSchema)) {
    const config = schema.styleSchema[type] as { propSchema?: unknown } | undefined;
    styles[type] = String(config?.propSchema ?? "");
  }
  return { blocks, inline, styles };
}

function sameSet(actual: readonly string[], declared: readonly string[]): { missing: string[]; extra: string[] } {
  const a = new Set(actual);
  const d = new Set(declared);
  return {
    missing: declared.filter((t) => !a.has(t)),
    extra: actual.filter((t) => !d.has(t)),
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * How an editor's schema differs from the one declared here: an empty list
 * when it matches. Checks the block, inline and style type names; the props
 * and content kind of each Keeper type; and the code block's default
 * language.
 */
export function keeperSchemaMismatches(schema: SchemaLike): string[] {
  const problems: string[] = [];
  const sets: Array<[string, string[], readonly string[]]> = [
    ["block", Object.keys(schema.blockSchema), KEEPER_BLOCK_TYPES],
    ["inline content", Object.keys(schema.inlineContentSchema), KEEPER_INLINE_TYPES],
    ["style", Object.keys(schema.styleSchema), KEEPER_STYLE_TYPES],
  ];
  for (const [what, actual, declared] of sets) {
    const { missing, extra } = sameSet(actual, declared);
    for (const t of missing) problems.push(`${what} type "${t}" is declared in @saas/blocks but missing from the schema`);
    for (const t of extra) problems.push(`${what} type "${t}" is in the schema but not declared in @saas/blocks`);
  }

  for (const [type, declared] of Object.entries({ ...KEEPER_CUSTOM_BLOCK_CONFIGS, ...MULTI_COLUMN_BLOCK_CONFIGS })) {
    const actual = schema.blockSchema[type];
    if (!actual) continue;
    if (actual.content !== declared.content) problems.push(`block "${type}" has content "${actual.content}", declared "${declared.content}"`);
    const want = Object.fromEntries(Object.entries(declared.propSchema).map(([k, v]) => [k, v.default]));
    const got = Object.fromEntries(Object.entries(actual.propSchema).map(([k, v]) => [k, v?.default]));
    if (!sameJson(sortObject(got), sortObject(want))) problems.push(`block "${type}" props ${JSON.stringify(got)} differ from the declared ${JSON.stringify(want)}`);
  }
  for (const [type, declared] of Object.entries(KEEPER_CUSTOM_INLINE_CONFIGS)) {
    const actual = schema.inlineContentSchema[type] as { content?: unknown; propSchema?: Record<string, { default?: unknown }> } | undefined;
    if (!actual || typeof actual !== "object") continue;
    if (actual.content !== declared.content) problems.push(`inline content "${type}" has content "${String(actual.content)}", declared "${declared.content}"`);
    const want = Object.fromEntries(Object.entries(declared.propSchema).map(([k, v]) => [k, v.default]));
    const got = Object.fromEntries(Object.entries(actual.propSchema ?? {}).map(([k, v]) => [k, v.default]));
    if (!sameJson(sortObject(got), sortObject(want))) problems.push(`inline content "${type}" props ${JSON.stringify(got)} differ from the declared ${JSON.stringify(want)}`);
  }
  const code = schema.blockSchema["codeBlock"];
  const language = code?.propSchema["language"]?.default;
  if (code && language !== CODE_BLOCK_DEFAULT_LANGUAGE) {
    problems.push(`codeBlock's default language is ${JSON.stringify(language)}, declared ${JSON.stringify(CODE_BLOCK_DEFAULT_LANGUAGE)}`);
  }
  return problems;
}

function sortObject(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
}

/** `schema`, unchanged, or a throw naming every way it differs from the declared one. */
export function assertKeeperSchema<S extends SchemaLike>(schema: S, editor: string): S {
  const problems = keeperSchemaMismatches(schema);
  if (problems.length > 0) {
    throw new Error(`The ${editor} editor's schema is not Keeper's (@saas/blocks):\n- ${problems.join("\n- ")}`);
  }
  return schema;
}
