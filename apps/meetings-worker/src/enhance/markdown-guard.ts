// DoS & stack-overflow guards around @saas/blocks/markdown (KM-9 M-1).
//
// KG-4: a copy of apps/mcp-worker/src/markdown-guard.ts, kept identical below
// this paragraph, so Enhance's model output goes through the same guard as an
// MCP write (risk KG-I). A Worker cannot import another Worker's source; if
// the two ever need to change, move the guard into @saas/blocks for both.
//
// Enforces the same block-count (200) and nesting-depth (20) limits as
// pages-worker BEFORE and AFTER calling markdownToBlocks, and clamps stored
// block tree depth iteratively before calling blocksToMarkdown.

import {
  blocksToMarkdown,
  markdownToBlocks,
  type BlocksToMarkdownOptions,
  type MarkdownBlock,
} from "@saas/blocks/markdown";

export const MCP_MAX_BLOCKS = 200;
export const MCP_MAX_DEPTH = 20;
const MCP_MAX_MARKDOWN_LINES = 4_000;
const MCP_MAX_RENDER_DEPTH = 64;

export class MarkdownLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarkdownLimitError";
  }
}

const DETAILS_TOKEN_RE = /<(\/?)details\b/gi;

/**
 * Fast linear-time pre-parse check rejecting pathological nesting (<details>,
 * blockquotes, indented lists) and excessive line counts before `fromMarkdown`
 * recurses on untrusted input.
 */
export function assertSafeMarkdownInput(markdown: string): void {
  const lines = markdown.split("\n");
  if (lines.length > MCP_MAX_MARKDOWN_LINES) {
    throw new MarkdownLimitError(
      `Markdown exceeds maximum of ${MCP_MAX_MARKDOWN_LINES} lines.`,
    );
  }

  let detailsDepth = 0;
  for (const line of lines) {
    // Count leading blockquote '>' nesting
    let quoteDepth = 0;
    let idx = 0;
    while (idx < line.length) {
      const ch = line[idx];
      if (ch === " " || ch === "\t") {
        idx += 1;
      } else if (ch === ">") {
        quoteDepth += 1;
        idx += 1;
      } else {
        break;
      }
    }
    if (quoteDepth > MCP_MAX_DEPTH) {
      throw new MarkdownLimitError(
        `Markdown blockquote nesting exceeds maximum depth of ${MCP_MAX_DEPTH}.`,
      );
    }

    // Count leading indentation depth for list items
    const trimmed = line.trimStart();
    if (/^(?:[-*+]|\d+\.)\s/.test(trimmed)) {
      const leadingSpaces = line.length - trimmed.length;
      if (Math.floor(leadingSpaces / 2) > MCP_MAX_DEPTH) {
        throw new MarkdownLimitError(
          `Markdown list nesting exceeds maximum depth of ${MCP_MAX_DEPTH}.`,
        );
      }
    }

    // Track <details> nesting depth
    DETAILS_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = DETAILS_TOKEN_RE.exec(line)) !== null) {
      if (m[1] === "/") {
        detailsDepth = Math.max(0, detailsDepth - 1);
      } else {
        detailsDepth += 1;
        if (detailsDepth > MCP_MAX_DEPTH) {
          throw new MarkdownLimitError(
            `Markdown <details> nesting exceeds maximum depth of ${MCP_MAX_DEPTH}.`,
          );
        }
      }
    }
  }
}

/**
 * Iteratively verifies total block count and nesting depth of parsed blocks.
 */
export function assertSafeBlockTree(
  blocks: readonly MarkdownBlock[],
  maxBlocks = MCP_MAX_BLOCKS,
  maxDepth = MCP_MAX_DEPTH,
): void {
  const stack: { block: MarkdownBlock; depth: number }[] = [];
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    stack.push({ block: blocks[i]!, depth: 1 });
  }

  let count = 0;
  while (stack.length > 0) {
    const { block, depth } = stack.pop()!;
    count += 1;
    if (count > maxBlocks) {
      throw new MarkdownLimitError(
        `Markdown produces more than ${maxBlocks} blocks (split into smaller writes).`,
      );
    }
    if (depth > maxDepth) {
      throw new MarkdownLimitError(
        `Markdown block nesting exceeds maximum depth of ${maxDepth}.`,
      );
    }
    const children = block.children;
    if (Array.isArray(children) && children.length > 0) {
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ block: children[i]!, depth: depth + 1 });
      }
    }
  }
}

/** Parse Markdown into BlockNote blocks with pre- and post-parse DoS guards. */
export function parseSafeMarkdown(markdown: string): MarkdownBlock[] {
  assertSafeMarkdownInput(markdown);
  const blocks = markdownToBlocks(markdown);
  assertSafeBlockTree(blocks);
  return blocks;
}

/** Iteratively clamp block nesting depth before rendering to Markdown. */
function clampBlocksDepth(
  blocks: readonly MarkdownBlock[],
  maxDepth: number,
  depth = 1,
): MarkdownBlock[] {
  if (depth >= maxDepth) {
    return blocks.map((b) => ({ ...b, children: [] }));
  }
  return blocks.map((b) => ({
    ...b,
    children: Array.isArray(b.children) && b.children.length > 0
      ? clampBlocksDepth(b.children, maxDepth, depth + 1)
      : [],
  }));
}

/** Convert BlockNote blocks to Markdown with a depth cap to prevent stack overflow. */
export function renderSafeMarkdown(
  blocks: readonly MarkdownBlock[],
  options?: BlocksToMarkdownOptions,
): string {
  return blocksToMarkdown(clampBlocksDepth(blocks, MCP_MAX_RENDER_DEPTH), options);
}
