import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { readPage, searchPages } from "../pages-client.js";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { asData, FAILED, line, pagesFailure, partOf, plain, readPart, refused, type Tool } from "./tool.js";

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;
/** The marks FTS puts around what matched. */
const MARKS_RE = /[\ue000\ue001]/g;

export const searchPagesTool: Tool = {
  requests: 1,
  definition: {
    name: "search_pages",
    description:
      "Full-text search over the pages, notes, databases and database rows the member can open, by title and text. Up to 20 results, best first, each with a number to cite, its page id and the words around the match. Use one to three telling words, not a sentence; try other words if it finds little. It matches the start of words, not their meaning.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "One to three words" } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  label: (input) => (typeof input.query === "string" ? `Searching for “${input.query.trim()}”` : "Searching"),
  async run(ctx, input) {
    const q = typeof input.query === "string" ? input.query.trim().slice(0, 200) : "";
    if (!q) return refused("query must be words to look for");
    const found = await searchPages(
      ctx.pages,
      ctx.orgPublicId,
      { q, ...(ctx.scope.kind === "teamspace" ? { teamspaceId: ctx.scope.teamspaceId } : {}) },
      ctx.actor,
      ctx.requestId,
    );
    if (!found.ok) return pagesFailure(found, "workspace");
    if (found.value.results.length === 0) return { ok: true, content: "Nothing found." };
    const rows = found.value.results.map(({ page, snippet, blockId }) => {
      const n = ctx.sources.add({ kind: page.kind, pageId: page.id, title: page.title, ...(blockId ? { blockId } : {}) });
      const inside = page.kind === "row" && page.databaseId ? ` of database ${page.databaseId}` : "";
      return `[${n}] ${line(page.title || "Untitled")} — ${page.kind}${inside}, ${page.id}, edited ${page.updatedAt.slice(0, 10)}\n    ${line(snippet.replace(MARKS_RE, ""))}`;
    });
    return { ok: true, content: asData({ kind: "search" }, rows.join("\n")) };
  },
};

export const readPageTool: Tool = {
  requests: 1,
  definition: {
    name: "read_page",
    description:
      "Read one page as Markdown by its id (pg_…), from a search or a link. With block_ids each block has its id before it, <!-- id:… -->, for propose_replace. A long page comes in parts: ask for the next with `part`. A database's rows are read with query_database, and what was said in a meeting with read_transcript; the meeting's page holds its notes.",
    input_schema: {
      type: "object",
      properties: { page_id: { type: "string" }, part: { type: "integer", description: "1, the default, is the start" }, block_ids: { type: "boolean" } },
      required: ["page_id"],
      additionalProperties: false,
    },
  },
  label: () => "Reading a page",
  async run(ctx, input) {
    const id = input.page_id;
    if (typeof id !== "string" || !PAGE_ID_RE.test(id)) return refused("page_id must be an id like pg_…");
    const part = readPart(input);
    if (!part) return refused("part must be 1 or more");
    const read = await readPage(ctx.pages, ctx.orgPublicId, id, ctx.actor, ctx.requestId);
    if (!read.ok) return pagesFailure(read, "page");
    const page = read.value;
    let markdown: string;
    try {
      markdown = plain(renderSafeMarkdown(page.blocks as MarkdownBlock[], { includeBlockIds: input.block_ids === true }));
    } catch {
      return FAILED;
    }
    const { text, parts } = partOf(markdown, part);
    if (part > parts) return refused(`The page has ${parts} part${parts === 1 ? "" : "s"}.`);
    const n = ctx.sources.add({ kind: page.kind, pageId: page.pageId, title: page.title });
    const trash = page.trashed ? "(This page is in the trash: it is no longer current. Say so if you use it.)\n" : "";
    const note =
      page.kind === "database"
        ? "(This is a database: read its rows with query_database.)\n"
        : page.kind === "row"
          ? `(This is a row of database ${page.databaseId ?? ""}: its properties are read with query_database, long ones whole with full.)\n`
          : "";
    return {
      ok: true,
      label: `Reading ${page.title ? `“${page.title.slice(0, 80)}”` : "an untitled page"}`,
      content: `Cite as [${n}].\n${asData({ page: page.pageId, title: page.title || "Untitled", part: `${part} of ${parts}` }, trash + note + (text.trim() || "(Nothing is written on it.)"))}`,
    };
  },
};
