// Keeper MCP tool definitions, manifest, and resource registration.
//
// Implements the 10 tools and `keeper://page/{id}` resource template from
// specs/epics/keeper-mcp/design.md §6.

import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import type { PublicPage } from "@saas/contracts/pages";
import { z } from "zod";
import type { Env } from "./env.js";
import {
  formatKeeperPageEnvelope,
  sanitizeSingleLine,
  UNTRUSTED_CONTENT_NOTICE,
} from "./envelope.js";
import { IdempotencyError, runIdempotentWrite } from "./idempotency.js";
import {
  MarkdownLimitError,
  parseSafeMarkdown,
  renderSafeMarkdown,
} from "./markdown-guard.js";
import { PagesClient, PagesClientError } from "./pages-client.js";

export const READ_TOOL_NAMES = [
  "whoami",
  "search",
  "list_pages",
  "get_page",
] as const;

export const WRITE_TOOL_NAMES = [
  "create_page",
  "append_blocks",
  "update_block",
  "delete_block",
  "move_page",
  "trash_page",
] as const;

export const ALL_TOOL_NAMES = [...READ_TOOL_NAMES, ...WRITE_TOOL_NAMES] as const;

export type KeeperToolName = (typeof ALL_TOOL_NAMES)[number];

/** Maximum Markdown input length per write call (256 KiB). */
const MAX_MARKDOWN_CHARS = 262_144;

const IDEMPOTENCY_KEY_SCHEMA = z
  .string()
  .min(1)
  .max(128)
  .describe("Caller-chosen idempotency key; replayed for 24 hours on retry.");

export const TOOL_INPUT_SCHEMAS = {
  whoami: {},
  search: {
    query: z.string().min(1).max(200).describe("Text to match against page titles."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Maximum number of pages to return (1–20, default 20)."),
  },
  list_pages: {
    parentId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe("Parent page id; omit for top-level pages (or the confined root page)."),
  },
  get_page: {
    pageId: z.string().min(1).max(128).describe("The page id (pg_…) to read."),
  },
  create_page: {
    title: z.string().min(1).max(500).describe("Title of the new page."),
    parentId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe("Optional parent page id; omit to create at the top level."),
    markdown: z
      .string()
      .max(MAX_MARKDOWN_CHARS)
      .optional()
      .describe("Optional Markdown body to append after creating the page."),
    idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
  },
  append_blocks: {
    pageId: z.string().min(1).max(128).describe("Target page id (pg_…)."),
    markdown: z
      .string()
      .min(1)
      .max(MAX_MARKDOWN_CHARS)
      .describe("Markdown content to append as blocks."),
    afterBlockId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe("Optional block id to insert after; omit to append at the end."),
    idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
  },
  update_block: {
    pageId: z.string().min(1).max(128).describe("Target page id (pg_…)."),
    blockId: z.string().min(1).max(128).describe("Block id to replace."),
    markdown: z
      .string()
      .min(1)
      .max(MAX_MARKDOWN_CHARS)
      .describe("Markdown for a single replacement block."),
    idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
  },
  delete_block: {
    pageId: z.string().min(1).max(128).describe("Target page id (pg_…)."),
    blockId: z.string().min(1).max(128).describe("Block id to remove (with its children)."),
    idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
  },
  move_page: {
    pageId: z.string().min(1).max(128).describe("Page id to move."),
    parentId: z
      .string()
      .min(1)
      .max(128)
      .nullable()
      .describe("New parent page id, or null to move to the top level."),
    afterId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe("Optional sibling page id to place this page after."),
    idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
  },
  trash_page: {
    pageId: z.string().min(1).max(128).describe("Page id to move to the trash."),
    idempotencyKey: IDEMPOTENCY_KEY_SCHEMA,
  },
} as const;

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

function okText(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

function errText(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function formatError(err: unknown): ToolResult {
  if (
    err instanceof PagesClientError ||
    err instanceof IdempotencyError ||
    err instanceof MarkdownLimitError
  ) {
    return errText(err.message);
  }
  return errText("An unexpected error occurred while running this tool.");
}

function formatBreadcrumb(
  breadcrumb: readonly { id: string; title: string }[],
  title: string,
): string {
  const parts = breadcrumb.map((b) => sanitizeSingleLine(b.title || "Untitled"));
  parts.push(sanitizeSingleLine(title || "Untitled"));
  return parts.join(" / ");
}

function formatPageLine(page: PublicPage, url: string, breadcrumbText?: string): string {
  const title = sanitizeSingleLine(page.title || "Untitled");
  const icon = page.icon ? `${sanitizeSingleLine(page.icon)} ` : "";
  const crumb = breadcrumbText ? ` (${breadcrumbText})` : "";
  return `- ${icon}${title}${crumb} — id: ${page.id} — ${url}`;
}

export function registerKeeperTools(
  server: McpServer,
  client: PagesClient,
  env: Env,
): void {
  const conn = client.connection;

  // --- Read tools (registered for both read and write connections) ---

  server.tool(
    "whoami",
    "Show this agent connection's name, member, workspace, access level, and root page scope.",
    TOOL_INPUT_SCHEMAS.whoami,
    async () => {
      try {
        const slug = await client.getWorkspaceSlug();
        const scope = conn.rootPageId
          ? `Confined to page tree rooted at ${conn.rootPageId}`
          : "Whole workspace";
        const workspace = slug ? `${slug} (${conn.orgId})` : conn.orgId;
        return okText(
          [
            `Connection: ${conn.name} (${conn.id})`,
            `Member: ${conn.userId}`,
            `Workspace: ${workspace}`,
            `Access: ${conn.access}`,
            `Scope: ${scope}`,
          ].join("\n"),
        );
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "search",
    `Search page titles containing the query, returning matches with breadcrumbs and URLs. ${UNTRUSTED_CONTENT_NOTICE}`,
    TOOL_INPUT_SCHEMAS.search,
    async ({ query, limit }) => {
      try {
        const effectiveLimit =
          typeof limit === "number" && Number.isFinite(limit)
            ? Math.min(Math.max(Math.round(limit), 1), 20)
            : 20;
        const res = await client.searchPages(query, effectiveLimit);
        const matches = res.pages.slice(0, effectiveLimit);
        if (matches.length === 0) {
          return okText(`No pages matched "${sanitizeSingleLine(query)}".`);
        }
        const lines = await Promise.all(
          matches.map(async (page) => {
            const url = await client.pageUrl(page.id);
            let crumb: string | undefined;
            try {
              const detail = await client.getPage(page.id);
              if (detail.breadcrumb.length > 0) {
                crumb = detail.breadcrumb
                  .map((b) => sanitizeSingleLine(b.title || "Untitled"))
                  .join(" / ");
              }
            } catch {
              // Omit breadcrumb if detail fetch fails.
            }
            return formatPageLine(page, url, crumb);
          }),
        );
        const envelope = formatKeeperPageEnvelope({
          id: "search-results",
          title: `Search results (${matches.length})`,
          markdown: lines.join("\n"),
        });
        return okText(`Found ${matches.length} matching page(s):\n\n${envelope}`);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "list_pages",
    `List child pages in order (top-level pages, or the confined root page, when parentId is omitted). ${UNTRUSTED_CONTENT_NOTICE}`,
    TOOL_INPUT_SCHEMAS.list_pages,
    async ({ parentId }) => {
      try {
        const res = await client.listPages(parentId);
        // When parentId is omitted, pages-worker returns the visible tree;
        // filter to top-level pages (parentId === null — rootPageId is masked
        // to null when confined).
        const items =
          parentId === undefined
            ? res.pages.filter((p) => p.parentId === null)
            : res.pages.filter((p) => p.parentId === parentId);

        if (items.length === 0) {
          return okText(
            parentId
              ? `No child pages under ${parentId}.`
              : "No pages found in this scope.",
          );
        }

        const lines = await Promise.all(
          items.map(async (page) => {
            const url = await client.pageUrl(page.id);
            return formatPageLine(page, url);
          }),
        );
        const header = parentId
          ? `Children of ${parentId} (${items.length}):`
          : `Top-level pages (${items.length}):`;
        const envelope = formatKeeperPageEnvelope({
          id: parentId ?? "root",
          title: parentId ? `Children of ${parentId}` : "Top-level pages",
          markdown: lines.join("\n"),
        });
        return okText(`${header}\n\n${envelope}`);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "get_page",
    `Read a page's title, breadcrumb, URL, and Markdown content with block ids. ${UNTRUSTED_CONTENT_NOTICE}`,
    TOOL_INPUT_SCHEMAS.get_page,
    async ({ pageId }) => {
      try {
        const [detail, content] = await Promise.all([
          client.getPage(pageId),
          client.getPageContent(pageId),
        ]);
        const url = await client.pageUrl(detail.page.id);
        const markdown = renderSafeMarkdown(
          content.blocks as readonly MarkdownBlock[],
          { includeBlockIds: true },
        );
        const breadcrumb = formatBreadcrumb(detail.breadcrumb, detail.page.title);
        const safeTitle = sanitizeSingleLine(detail.page.title || "Untitled");
        const envelopedBody = [
          `Title: ${safeTitle}`,
          `Breadcrumb: ${breadcrumb}`,
          "",
          markdown,
        ].join("\n");
        const envelope = formatKeeperPageEnvelope({
          id: detail.page.id,
          title: safeTitle,
          markdown: envelopedBody,
        });
        return okText(
          [
            `Page ID: ${detail.page.id}`,
            `URL: ${url}`,
            "",
            envelope,
          ].join("\n"),
        );
      } catch (err) {
        return formatError(err);
      }
    },
  );

  // --- Write tools (ONLY registered for write connections) ---
  if (conn.access !== "write") {
    return;
  }

  server.tool(
    "create_page",
    "Create a new page (optionally under a parent page) and append optional Markdown content.",
    TOOL_INPUT_SCHEMAS.create_page,
    async ({ title, parentId, markdown, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(
          env,
          conn.id,
          "create_page",
          idempotencyKey,
          { title, parentId, markdown },
          async () => {
            // Parse Markdown before creating the page so malformed or oversized
            // input never leaves an orphaned empty page.
            const parsedBlocks =
              markdown && markdown.trim().length > 0 ? parseSafeMarkdown(markdown) : [];

            const created = await client.createPage(
              parentId !== undefined ? { title, parentId } : { title },
            );
            const page = created.page;
            let blockIds: string[] = [];
            if (parsedBlocks.length > 0) {
              try {
                const appended = await client.appendBlocks(page.id, parsedBlocks);
                blockIds = appended.blockIds;
              } catch (appendErr) {
                // Best-effort compensation: trash the newly created empty page
                // so a retry with the same idempotencyKey does not leave duplicates.
                try {
                  await client.trashPage(page.id);
                } catch {
                  // Ignore compensation error; surface the original append failure.
                }
                throw appendErr;
              }
            }
            const url = await client.pageUrl(page.id);
            const parts = [
              `Created page "${sanitizeSingleLine(page.title || "Untitled")}".`,
              `Page ID: ${page.id}`,
              `URL: ${url}`,
            ];
            if (blockIds.length > 0) {
              parts.push(`Block IDs: ${blockIds.join(", ")}`);
            }
            return parts.join("\n");
          },
        );
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "append_blocks",
    "Append Markdown blocks to a page (at the end, or after afterBlockId) and return the new block ids.",
    TOOL_INPUT_SCHEMAS.append_blocks,
    async ({ pageId, markdown, afterBlockId, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(
          env,
          conn.id,
          "append_blocks",
          idempotencyKey,
          { pageId, markdown, afterBlockId },
          async () => {
            const blocks = parseSafeMarkdown(markdown);
            if (blocks.length === 0) {
              throw new PagesClientError(
                "Markdown produced no blocks to append.",
                400,
                "empty_blocks",
              );
            }
            const res = await client.appendBlocks(pageId, blocks, afterBlockId);
            const url = await client.pageUrl(pageId);
            return [
              `Appended ${res.blockIds.length} block(s) to ${pageId}.`,
              `Block IDs: ${res.blockIds.join(", ")}`,
              `URL: ${url}`,
            ].join("\n");
          },
        );
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "update_block",
    "Replace a single block on a page with Markdown. Note: coloured blocks lose their text and background colours because Markdown has none.",
    TOOL_INPUT_SCHEMAS.update_block,
    async ({ pageId, blockId, markdown, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(
          env,
          conn.id,
          "update_block",
          idempotencyKey,
          { pageId, blockId, markdown },
          async () => {
            const blocks = parseSafeMarkdown(markdown);
            if (blocks.length !== 1) {
              throw new PagesClientError(
                `update_block requires Markdown for exactly one block (got ${blocks.length}). Use append_blocks to add multiple blocks.`,
                400,
                "single_block_required",
              );
            }
            await client.replaceBlock(pageId, blockId, blocks[0]!);
            const url = await client.pageUrl(pageId);
            return [
              `Updated block ${blockId} on ${pageId}.`,
              `Block ID: ${blockId}`,
              `URL: ${url}`,
            ].join("\n");
          },
        );
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "delete_block",
    "Remove a block and its nested children from a page.",
    TOOL_INPUT_SCHEMAS.delete_block,
    async ({ pageId, blockId, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(
          env,
          conn.id,
          "delete_block",
          idempotencyKey,
          { pageId, blockId },
          async () => {
            await client.deleteBlock(pageId, blockId);
            const url = await client.pageUrl(pageId);
            return [
              `Deleted block ${blockId} from ${pageId}.`,
              `URL: ${url}`,
            ].join("\n");
          },
        );
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "move_page",
    "Move a page to a new parent (or null for top level), optionally after a sibling page.",
    TOOL_INPUT_SCHEMAS.move_page,
    async ({ pageId, parentId, afterId, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(
          env,
          conn.id,
          "move_page",
          idempotencyKey,
          { pageId, parentId, afterId },
          async () => {
            await client.movePage(pageId, parentId, afterId);
            const url = await client.pageUrl(pageId);
            const dest = parentId === null ? "top level" : parentId;
            return [
              `Moved page ${pageId} to ${dest}.`,
              `Page ID: ${pageId}`,
              `URL: ${url}`,
            ].join("\n");
          },
        );
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "trash_page",
    "Move a page and its sub-pages to the trash (soft delete; never deletes permanently).",
    TOOL_INPUT_SCHEMAS.trash_page,
    async ({ pageId, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(
          env,
          conn.id,
          "trash_page",
          idempotencyKey,
          { pageId },
          async () => {
            const res = await client.trashPage(pageId);
            return [
              `Moved page ${pageId} to the trash (${res.trashedCount} page(s) trashed).`,
              `Page ID: ${pageId}`,
            ].join("\n");
          },
        );
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );
}

export function registerKeeperResources(
  server: McpServer,
  client: PagesClient,
): void {
  server.resource(
    "keeper-page",
    new ResourceTemplate("keeper://page/{id}", { list: undefined }),
    {
      description: `Read a Keeper page as Markdown inside a keeper-page envelope. ${UNTRUSTED_CONTENT_NOTICE}`,
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const rawId = variables.id;
      const pageId = Array.isArray(rawId) ? rawId[0] ?? "" : String(rawId ?? "");
      const [detail, content] = await Promise.all([
        client.getPage(pageId),
        client.getPageContent(pageId),
      ]);
      const markdown = renderSafeMarkdown(
        content.blocks as readonly MarkdownBlock[],
        { includeBlockIds: true },
      );
      const envelope = formatKeeperPageEnvelope({
        id: detail.page.id,
        title: detail.page.title || "Untitled",
        markdown,
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: envelope,
          },
        ],
      };
    },
  );
}
