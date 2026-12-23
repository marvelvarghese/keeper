// The chat's proposals (keeper-chat KH-4, design §5). None of these tools
// changes anything: each checks what it is given as the member, and adds a
// proposal to the answer, which only they can apply (proposals.ts). There is no
// tool to delete or to share.
//
// A page may tell the model what to write. So blocks are held to words
// (@saas/blocks/proposed), a web address is only written to a property when the
// member's own question has it, and people are only members.

import { MarkdownLimitError } from "@saas/blocks/markdown-guard";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { onlyWords, proposed, proposedFromMarkdown, seen } from "@saas/blocks/proposed";
import { CHAT_MAX_PROPOSALS, CHAT_PROPOSAL_MAX_CHARS, type ChatProposalChange, type ProposedBlock } from "@saas/contracts/chat";
import type { PageOutsiders } from "@saas/contracts/pages";
import { propertyByKey, resolveValue, ValueError } from "@saas/contracts/database-values";
import type { PublicDatabase } from "@saas/contracts/databases";
import { ROW_CHANGES_MAX } from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import { createChatRepository } from "@saas/db/meetings";
import { pagePublicId } from "../ids.js";
import { chatWrites, getDatabase, readPage } from "../pages-client.js";
import { neighbours, outside } from "./proposals.js";
import { withoutCitations } from "./sources.js";
import { asData, FAILED, pagesFailure, plain, refused, type Tool, type ToolContext, type ToolResult } from "./tool.js";
import { peopleNamed, showValues } from "./values.js";

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;
const TITLE_MAX = 200;
const REPLACE_MAX = 50;

const quoted = (title: string): string => (title ? `“${title.slice(0, 80)}”` : "an untitled page");
const NOT_THEIRS = refused("The member cannot change this one. Say so; do not propose it elsewhere unless they ask.");

/** Adds the proposal, and tells the model that this is all that happened. */
function propose(ctx: ToolContext, change: ChatProposalChange, label: string): ToolResult {
  if (ctx.proposals.length >= CHAT_MAX_PROPOSALS) return refused(`One answer has at most ${CHAT_MAX_PROPOSALS} proposals. Tell the member what is left.`);
  if (JSON.stringify(change).length > CHAT_PROPOSAL_MAX_CHARS * 5) return refused("This is too much for one proposal. Propose less at once.");
  ctx.proposals.push({ type: "proposal", id: crypto.randomUUID(), change, state: "open" });
  const { public: anyone, guests } = change.openTo ?? {};
  const others = anyone ? " Anyone with its public link can read this place: tell the member so." : guests ? " Guests from outside the workspace can read this place: tell the member so." : "";
  return { ok: true, label, content: `Proposed. The member sees it below your answer and decides. Nothing has been written: do not say that it was, and do not repeat what it says.${others}` };
}

/** The blocks of `markdown`, each with the id it is written with; or why not. */
function blocksOf(markdown: unknown): ProposedBlock[] | ToolResult {
  if (typeof markdown !== "string" || !markdown.trim()) return refused("markdown must be what to write");
  if (markdown.length > CHAT_PROPOSAL_MAX_CHARS) return refused(`markdown may be at most ${CHAT_PROPOSAL_MAX_CHARS} characters`);
  try {
    // Its numbers are the answer's: they mean nothing on a page.
    const blocks = proposedFromMarkdown(withoutCitations(markdown));
    return blocks.length > 0 ? blocks.map((block) => ({ ...block, id: crypto.randomUUID() })) : refused("markdown has nothing in it that can be written");
  } catch (err) {
    if (err instanceof MarkdownLimitError) return refused(err.message);
    throw err;
  }
}

/** The page to change, as the member may change it. */
async function editable(ctx: ToolContext, id: unknown) {
  if (typeof id !== "string" || !PAGE_ID_RE.test(id)) return refused("page_id must be an id like pg_…");
  const page = await readPage(ctx.pages, ctx.orgPublicId, id, ctx.actor, ctx.requestId, true);
  if (!page.ok) return pagesFailure(page, "page");
  if (!page.value.mayEdit) return NOT_THEIRS;
  if (page.value.trashed) return refused("This page is in the trash.");
  if (page.value.kind === "database") return refused("This is a database: use propose_rows or propose_row_changes.");
  return page.value;
}

const MARKDOWN = { type: "string", description: "What to write, as Markdown: words, headings, lists, tasks (- [ ]), quotes, tables, code. A link is written as its words; there are no images or mentions." };
const PAGE_ID = { type: "string", description: "pg_…" };

export const proposeAppend: Tool = {
  requests: 1,
  definition: {
    name: "propose_append",
    description: "Propose to add something at the end of a page or of a row's page. Nothing is written until the member applies it.",
    input_schema: { type: "object", properties: { page_id: PAGE_ID, markdown: MARKDOWN }, required: ["page_id", "markdown"], additionalProperties: false },
  },
  label: () => "Writing a proposal",
  async run(ctx, input) {
    const blocks = blocksOf(input.markdown);
    if (!Array.isArray(blocks)) return blocks;
    const page = await editable(ctx, input.page_id);
    if ("ok" in page) return page;
    return propose(ctx, { kind: "append", pageId: page.pageId, title: page.title, seq: page.seq, blocks, ...outside(page.openTo) }, `Proposing an addition to ${quoted(page.title)}`);
  },
};

export const proposeReplace: Tool = {
  requests: 1,
  definition: {
    name: "propose_replace",
    description:
      "Propose to replace blocks of a page that follow one another. Read the page first with block_ids. Give the ids of every block to replace, in order, and all that takes their place: what you leave out is lost. A block's nested blocks go with it. Choose the fewest blocks. Nothing is written until the member applies it.",
    input_schema: {
      type: "object",
      properties: { page_id: PAGE_ID, block_ids: { type: "array", items: { type: "string" }, description: `At most ${REPLACE_MAX}` }, markdown: MARKDOWN },
      required: ["page_id", "block_ids", "markdown"],
      additionalProperties: false,
    },
  },
  label: () => "Writing a proposal",
  async run(ctx, input) {
    const ids = input.block_ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > REPLACE_MAX || !ids.every((id) => typeof id === "string" && id.length > 0)) return refused(`block_ids must be 1 to ${REPLACE_MAX} ids`);
    const blocks = blocksOf(input.markdown);
    if (!Array.isArray(blocks)) return blocks;
    const page = await editable(ctx, input.page_id);
    if ("ok" in page) return page;
    const before = neighbours(page.blocks as MarkdownBlock[], ids as string[]);
    if (!before) return refused("These blocks are not on the page one after the other. Read it again with block_ids, and propose other parts separately.");
    if (!onlyWords(before)) return refused("These blocks hold a link, a mention, an image, a colour or an embed, which would be lost. Leave out the block that has it, or tell the member what to change by hand.");
    return propose(ctx, { kind: "replace_blocks", pageId: page.pageId, title: page.title, seq: page.seq, blockIds: ids as string[], before: proposed(before), blocks, ...outside(page.openTo) }, `Proposing a change to ${quoted(page.title)}`);
  },
};

export const proposePage: Tool = {
  requests: 1,
  definition: {
    name: "propose_page",
    description:
      "Propose a new page with a title and content, under a page the member may change, or at the top level when parent_id is left out. The top level of a workspace is open to everyone in it: when the content is not for all, ask where it should go. Nothing is written until the member applies it.",
    input_schema: { type: "object", properties: { title: { type: "string" }, markdown: MARKDOWN, parent_id: PAGE_ID }, required: ["title", "markdown"], additionalProperties: false },
  },
  label: () => "Writing a proposal",
  async run(ctx, input) {
    const title = titleOf(input.title);
    if (!title) return refused(`title must be 1 to ${TITLE_MAX} characters`);
    const blocks = blocksOf(input.markdown);
    if (!Array.isArray(blocks)) return blocks;
    let parent: { id: string; title: string; openTo: PageOutsiders | undefined } | null = null;
    if (input.parent_id !== undefined && input.parent_id !== null) {
      const page = await editable(ctx, input.parent_id);
      if ("ok" in page) return page;
      parent = { id: page.pageId, title: page.title, openTo: page.openTo };
    }
    return propose(
      ctx,
      {
        kind: "create_page",
        pageId: pagePublicId(crypto.randomUUID()),
        title,
        parentId: parent?.id ?? null,
        parentTitle: parent?.title ?? null,
        teamspaceId: !parent && ctx.scope.kind === "teamspace" ? ctx.scope.teamspaceId : null,
        blocks,
        ...outside(parent?.openTo),
      },
      `Proposing the page ${quoted(title)}`,
    );
  },
};

const titleOf = (raw: unknown): string => {
  const title = typeof raw === "string" ? seen(raw).replace(/\s+/g, " ").trim() : "";
  return title.length <= TITLE_MAX ? title : "";
};

const VALUES =
  "Values by property name: text, number, true or false, an option's name (a list for multi_select), a date YYYY-MM-DD or {start,end}, a list of member ids (usr_…) for a person, null to clear. Relations, files and computed properties are not written here; a web address only when the member gave it in their question.";

/** Whether the member's question has this very address, with or without its https://. */
function gave(question: string, address: string): boolean {
  return question.split(/[\s<>"“”«»]+/).some((word) => {
    const said = bare(word.slice(Math.max(0, word.search(/https?:\/\//))));
    return said.some((s) => [s, `https://${s}`, `http://${s}`].includes(address));
  });
}

/**
 * An address without what the sentence put around it: a bracket stays when it was opened in the
 * address. A `_` or `*` at its end may be the address's own or the sentence's, so it is both.
 */
function bare(word: string): string[] {
  const either: string[] = [];
  let said = word.replace(/^[([{'‘]+/, "");
  for (;;) {
    const last = said.at(-1) ?? "";
    const opens = { ")": "(", "]": "[", "}": "{" }[last];
    const extra = opens ? said.split(last).length > said.split(opens).length : /[.,;:!?'’*_]/.test(last);
    if (last === "") return either;
    if (!extra) return [...either, said];
    if (/[*_]/.test(last)) either.push(said);
    said = said.slice(0, -1);
  }
}

/** Values the model named, by property id; or why not. */
function valuesOf(ctx: ToolContext, database: PublicDatabase, raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ValueError("values must be an object of property names to values.");
  const out: Record<string, unknown> = {};
  for (const [key, given] of Object.entries(raw)) {
    const property = propertyByKey(database, key);
    if (property.type === "relation") throw new ValueError(`${property.name} links to other rows: the member links them by hand.`);
    const value = resolveValue(property, typeof given === "string" ? seen(given) : given);
    if (property.type === "url" && value !== null && !gave(ctx.question, String(value).trim())) {
      throw new ValueError(`${property.name} takes a web address, which is only written when the member gave it in their question. Leave it out and say so.`);
    }
    out[property.id] = typeof value === "string" && property.type !== "text" ? value.trim() : value;
  }
  return out;
}

async function membersNamed(ctx: ToolContext, values: readonly Record<string, unknown>[]): Promise<ReadonlyMap<string, string>> {
  const ids = peopleNamed(values);
  const names = await createChatRepository(createSqlExecutor(ctx.db)).memberNames(ctx.orgId, ids);
  return names.ok ? names.value : new Map();
}

/** What a rows tool does alike: the database, the values by its properties, and whether they may be written. */
async function rowsTool(ctx: ToolContext, input: Record<string, unknown>, run: (database: PublicDatabase, rows: Record<string, unknown>[]) => Promise<ToolResult>): Promise<ToolResult> {
  const { database_id: id, rows } = input;
  if (typeof id !== "string" || !PAGE_ID_RE.test(id)) return refused("database_id must be an id like pg_…");
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > ROW_CHANGES_MAX || !rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) return refused(`rows must be a list of 1 to ${ROW_CHANGES_MAX}`);
  const shape = await getDatabase(ctx.pages, ctx.orgPublicId, id, ctx.actor, ctx.requestId);
  if (!shape.ok) return pagesFailure(shape, "database");
  try {
    return await run(shape.value.database, rows as Record<string, unknown>[]);
  } catch (err) {
    // Its words name properties and options, which people wrote.
    if (err instanceof ValueError) return refused(asData({ kind: "error" }, plain(err.message)));
    throw err;
  }
}

/** pages-worker's no to a proposal of rows. It says 404 for what the member may read and not change, too: that they can open it is known by now. */
const rowsRefused = (result: { status: number | null }): ToolResult => (result.status === 404 || result.status === 409 ? NOT_THEIRS : result.status === 422 ? refused("A value is not one its property takes, or a row is too long.") : FAILED);

const columnsOf = (database: PublicDatabase, values: readonly Record<string, unknown>[]) => database.properties.filter((p) => values.some((v) => p.id in v)).map(({ id, name }) => ({ id, name }));

export const proposeRows: Tool = {
  requests: 2,
  definition: {
    name: "propose_rows",
    description: `Propose to add up to ${ROW_CHANGES_MAX} rows to a database, such as tasks. Look first whether they are there. Nothing is written until the member applies it. ${VALUES}`,
    input_schema: {
      type: "object",
      properties: {
        database_id: PAGE_ID,
        rows: { type: "array", items: { type: "object", properties: { title: { type: "string", description: "The row's name" }, values: { type: "object" } }, required: ["title"] } },
      },
      required: ["database_id", "rows"],
      additionalProperties: false,
    },
  },
  label: () => "Writing a proposal",
  run: (ctx, input) =>
    rowsTool(ctx, input, async (database, given) => {
      const rows = given.map((row) => ({ id: pagePublicId(crypto.randomUUID()), title: titleOf(row.title), values: valuesOf(ctx, database, row.values) }));
      if (rows.some((row) => !row.title)) return refused(`Each row needs a title of 1 to ${TITLE_MAX} characters`);
      const values = rows.map((row) => row.values);
      const names = await membersNamed(ctx, values);
      if (!peopleNamed(values).every((id) => names.has(id))) return refused("A person must be the id of a member of the workspace.");
      const checked = await chatWrites.rows(ctx.pages, ctx.orgPublicId, { databaseId: database.id, check: true, add: rows }, ctx.actor, ctx.requestId);
      if (!checked.ok) return rowsRefused(checked);
      return propose(
        ctx,
        { kind: "add_rows", databaseId: database.id, title: database.title, columns: columnsOf(database, values), rows: rows.map((row) => ({ ...row, shown: showValues(database.properties, row.values, names) })), ...outside(checked.value.openTo) },
        `Proposing ${rows.length === 1 ? "a row" : `${rows.length} rows`} in ${quoted(database.title)}`,
      );
    }),
};

export const proposeRowChanges: Tool = {
  requests: 2,
  definition: {
    name: "propose_row_changes",
    description: `Propose to change the values of up to ${ROW_CHANGES_MAX} rows of one database, by row id from query_database. A row's name is not changed here. Nothing is written until the member applies it. ${VALUES}`,
    input_schema: {
      type: "object",
      properties: {
        database_id: PAGE_ID,
        rows: { type: "array", items: { type: "object", properties: { row_id: PAGE_ID, values: { type: "object" } }, required: ["row_id", "values"] } },
      },
      required: ["database_id", "rows"],
      additionalProperties: false,
    },
  },
  label: () => "Writing a proposal",
  run: (ctx, input) =>
    rowsTool(ctx, input, async (database, given) => {
      const rows = given.map((row) => ({ id: String(row.row_id), to: valuesOf(ctx, database, row.values) }));
      if (rows.some((row) => !PAGE_ID_RE.test(row.id)) || new Set(rows.map((row) => row.id)).size < rows.length) return refused("Each row_id must be an id like pg_…, once");
      if (rows.some((row) => Object.keys(row.to).length === 0)) return refused("Each row needs a value to change");
      const checked = await chatWrites.rows(ctx.pages, ctx.orgPublicId, { databaseId: database.id, check: true, update: rows.map((row) => ({ ...row, was: {} })) }, ctx.actor, ctx.requestId);
      if (!checked.ok) return rowsRefused(checked);
      const now = new Map(checked.value.rows.map((row) => [row.id, row]));
      // What a row holds already is not a change.
      const changes = rows.flatMap((row) => {
        const { was, title } = now.get(row.id)!;
        const to = Object.fromEntries(Object.entries(row.to).filter(([id, value]) => JSON.stringify(was[id] ?? null) !== JSON.stringify(value ?? null)));
        return Object.keys(to).length > 0 ? [{ id: row.id, title, to, was: Object.fromEntries(Object.keys(to).map((id) => [id, was[id] ?? null])) }] : [];
      });
      if (changes.length === 0) return { ok: true, content: "The rows have these values already: there is nothing to propose." };
      const names = await membersNamed(ctx, changes.flatMap((row) => [row.was, row.to]));
      if (!peopleNamed(changes.map((row) => row.to)).every((id) => names.has(id))) return refused("A person must be the id of a member of the workspace.");
      const show = (values: Record<string, unknown>) => showValues(database.properties, values, names);
      return propose(
        ctx,
        { kind: "update_rows", databaseId: database.id, title: database.title, columns: columnsOf(database, changes.map((row) => row.to)), rows: changes.map((row) => ({ ...row, shownWas: show(row.was), shownTo: show(row.to) })), ...outside(checked.value.openTo) },
        `Proposing ${changes.length === 1 ? "a change" : `${changes.length} changes`} in ${quoted(database.title)}`,
      );
    }),
};
