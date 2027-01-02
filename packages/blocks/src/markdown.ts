// Markdown ↔ BlockNote JSON conversion for Keeper.
//
// Depends ONLY on mdast-util-from-markdown, mdast-util-to-markdown, and their
// GFM extensions. No BlockNote, no DOM, no Node built-ins — safe to bundle for
// Cloudflare Workers (workerd).

import type {
  Blockquote,
  Code,
  Delete,
  Emphasis,
  Heading,
  Html,
  Image,
  InlineCode,
  Link,
  List,
  ListItem,
  Paragraph,
  PhrasingContent,
  Root,
  RootContent,
  Strong,
  Table,
  TableCell as MdastTableCell,
  TableRow,
  Text,
  ThematicBreak,
} from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown, gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import { gfm } from "micromark-extension-gfm";
import { mathFromMarkdown, mathToMarkdown, type InlineMath, type Math as MathBlock } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { parsePiece, pieceProps, type Piece } from "@saas/contracts/pieces";
import { canonicalLink, embedFor } from "./embeds.js";
import { dateMentionText } from "./reminders.js";

// ---------------------------------------------------------------------------
// Public BlockNote-compatible JSON types (plain data, no @blocknote/core)
// ---------------------------------------------------------------------------

export interface MarkdownTextStyles {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  underline?: boolean;
  textColor?: string;
  backgroundColor?: string;
  [key: string]: unknown;
}

export interface MarkdownInlineText {
  type: "text";
  text: string;
  styles: MarkdownTextStyles;
}

export interface MarkdownInlineLink {
  type: "link";
  href: string;
  content: MarkdownInlineText[];
}

export interface MarkdownInlinePageLink {
  type: "pageLink";
  props: {
    pageId: string;
  };
}

export type MarkdownInlineContent =
  | MarkdownInlineText
  | MarkdownInlineLink
  | MarkdownInlinePageLink
  | { type: string; [key: string]: unknown };

export interface MarkdownTableCell {
  type: "tableCell";
  props?: Record<string, unknown>;
  content: MarkdownInlineContent[];
}

export interface MarkdownTableContent {
  type: "tableContent";
  columnWidths?: (number | undefined)[];
  headerRows?: number;
  headerCols?: number;
  rows: {
    cells: (MarkdownInlineContent[] | MarkdownTableCell)[];
  }[];
}

export interface MarkdownBlock {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: MarkdownInlineContent[] | MarkdownTableContent | string;
  children?: MarkdownBlock[];
  /** KB-4: a synced block's content, as pages-worker's content route gives it to readers who may see it. */
  syncedContent?: MarkdownBlock[];
  /** KB-4: "none" when the reader may not see the synced block's content. */
  syncedAccess?: string;
}

export interface BlocksToMarkdownOptions {
  /** Precede every block with `<!-- id:<blockId> -->` (default: true). */
  includeBlockIds?: boolean;
  /** Optional map of pageId → title for rendering `pageLink` inline nodes. */
  pageTitles?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
}

export interface MarkdownToBlocksOptions {
  /** Custom id generator for newly created blocks (default: `crypto.randomUUID`). */
  idGenerator?: () => string;
}

// ---------------------------------------------------------------------------
// Constants & helpers
// ---------------------------------------------------------------------------

const PAGE_URL_PREFIX = "keeper://page/";
const FILE_URL_PREFIX = "keeper://file/";
const DEFAULT_CALLOUT_EMOJI = "💡";

const ID_COMMENT_RE = /^<!--\s*id:[^\s>]+\s*-->$/;
const PLACEHOLDER_COMMENT_RE = /^<!--\s*keeper:block\s+type=[^\s>]+\s*-->$/;
// KB-2: a column layout is its columns one after the other, between markers.
const COLUMNS_OPEN_RE = /^<!--\s*columns\s*-->$/;
const COLUMNS_CLOSE_RE = /^<!--\s*\/columns\s*-->$/;
const COLUMN_RE = /^<!--\s*column(?:\s+width=([0-9]*\.?[0-9]+))?\s*-->$/;
const TOC_MARKER = "[toc]";
// KB-6: a button is `[button: label]`; an agent cannot click one.
const BUTTON_RE = /^\[button:\s*([^\]\n]{0,80})\]$/;

// KQ-2: a piece is a comment with its settings; `<` and `>` are escaped, so nothing in them ends it.
const PIECE_RE = /^<!--\s*piece\s+([a-z]{1,20})\s+(\{.*\})\s*-->$/;
function pieceComment(piece: Piece): string {
  const { kind, spec } = pieceProps(piece);
  return `<!-- piece ${kind} ${spec.replace(/[<>]/g, (c) => (c === "<" ? "\\u003c" : "\\u003e"))} -->`;
}
// KB-5: an embed is its link, after a marker that tells it from a bookmark.
const EMBED_MARKER_RE = /^<!--\s*embed\s*-->$/;
// KB-4: a synced block's content between markers naming its id.
const SYNCED_OPEN_RE = /^<!--\s*synced\s+(syn_[0-9a-f]{32})(?:\s+[^>]*)?\s*-->$/;
const SYNCED_CLOSE_RE = /^<!--\s*\/synced\s*-->$/;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|ogv|mkv)$/i;
const EMOJI_PREFIX_RE =
  /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u;

function sanitizeCommentToken(value: string): string {
  // Prevent breaking out of HTML comments (`-->` or `--`).
  return value.replace(/[^a-zA-Z0-9_.:-]/g, "_").replace(/--+/g, "_");
}

function lookupPageTitle(
  pageId: string,
  pageTitles?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): string {
  if (!pageTitles) return pageId;
  if (pageTitles instanceof Map) {
    return pageTitles.get(pageId) ?? pageId;
  }
  const title = (pageTitles as Record<string, string>)[pageId];
  return typeof title === "string" && title.length > 0 ? title : pageId;
}

function serializeMdast(node: Root | RootContent): string {
  const root: Root =
    node.type === "root" ? node : { type: "root", children: [node] };
  return toMarkdown(root, {
    extensions: [gfmToMarkdown(), mathToMarkdown()],
    bullet: "-",
    emphasis: "_",
    strong: "*",
    rule: "-",
    fences: true,
    listItemIndent: "one",
  }).trimEnd();
}

function serializeInline(nodes: PhrasingContent[]): string {
  if (nodes.length === 0) return "";
  const para: Paragraph = { type: "paragraph", children: nodes };
  return serializeMdast(para);
}

function indentLines(text: string, spaces: number): string {
  if (spaces <= 0) return text;
  const prefix = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? prefix + line : line))
    .join("\n");
}

function isInlineContentArray(
  content: MarkdownBlock["content"],
): content is MarkdownInlineContent[] {
  return Array.isArray(content);
}

function isTableContent(
  content: MarkdownBlock["content"],
): content is MarkdownTableContent {
  return (
    typeof content === "object" &&
    content !== null &&
    !Array.isArray(content) &&
    content.type === "tableContent"
  );
}

function extractPlainText(content: MarkdownBlock["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (item.type === "text" && typeof item.text === "string") {
        return item.text;
      }
      if (item.type === "link" && Array.isArray(item.content)) {
        return item.content
          .map((t) => (typeof t.text === "string" ? t.text : ""))
          .join("");
      }
      return "";
    })
    .join("");
}

function defaultIdGenerator(): string {
  const webCrypto = (
    globalThis as unknown as {
      crypto?: { randomUUID?: () => string };
    }
  ).crypto;
  if (typeof webCrypto?.randomUUID === "function") {
    return webCrypto.randomUUID();
  }
  return `blk_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

// ---------------------------------------------------------------------------
// Blocks → Markdown
// ---------------------------------------------------------------------------

function styledTextToMdast(item: MarkdownInlineText): PhrasingContent {
  const text = item.text ?? "";
  const styles = item.styles ?? {};

  // Code spans cannot contain nested emphasis/strong in CommonMark; wrap
  // outer styles around inlineCode if present.
  let node: PhrasingContent = styles.code
    ? ({ type: "inlineCode", value: text } satisfies InlineCode)
    : ({ type: "text", value: text } satisfies Text);

  // Drop textColor, backgroundColor, underline per design §5.
  if (styles.strike) {
    node = { type: "delete", children: [node] } satisfies Delete;
  }
  if (styles.italic) {
    node = { type: "emphasis", children: [node] } satisfies Emphasis;
  }
  if (styles.bold) {
    node = { type: "strong", children: [node] } satisfies Strong;
  }
  return node;
}

function inlineContentToMdast(
  content: MarkdownBlock["content"],
  options: BlocksToMarkdownOptions,
): PhrasingContent[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ type: "text", value: content }] : [];
  }
  if (!isInlineContentArray(content)) return [];

  const result: PhrasingContent[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;

    if (item.type === "text") {
      const textItem = item as MarkdownInlineText;
      if (typeof textItem.text === "string" && textItem.text.length > 0) {
        result.push(styledTextToMdast(textItem));
      }
    } else if (item.type === "link") {
      const linkItem = item as MarkdownInlineLink;
      const children = Array.isArray(linkItem.content)
        ? linkItem.content
            .filter((t) => typeof t.text === "string" && t.text.length > 0)
            .map(styledTextToMdast)
        : [];
      if (children.length === 0) {
        children.push({ type: "text", value: linkItem.href ?? "" });
      }
      result.push({
        type: "link",
        url: linkItem.href ?? "",
        children,
      } satisfies Link);
    } else if (item.type === "dateMention") {
      // KB-7: a date mention reads as its ISO date.
      const props = (item as { props?: Record<string, unknown> }).props ?? {};
      const text = dateMentionText(props);
      if (text) result.push({ type: "text", value: text });
    } else if (item.type === "inlineEquation") {
      // KB-3: `$…$`.
      const props = (item as { props?: { latex?: unknown } }).props;
      // One line, trimmed: a line break would end the paragraph, and an edge
      // space would read back as text.
      const latex = typeof props?.latex === "string" ? props.latex.replace(/\s*[\r\n]+\s*/g, " ").trim() : "";
      if (latex.length > 0) result.push({ type: "inlineMath", value: latex } satisfies InlineMath);
    } else if (item.type === "pageLink") {
      const pageLink = item as MarkdownInlinePageLink;
      const pageId =
        typeof pageLink.props?.pageId === "string" ? pageLink.props.pageId : "";
      const title = lookupPageTitle(pageId, options.pageTitles);
      result.push({
        type: "link",
        url: `${PAGE_URL_PREFIX}${pageId}`,
        children: [{ type: "text", value: title }],
      } satisfies Link);
    }
  }
  return result;
}

function blockIdLine(
  block: MarkdownBlock,
  options: BlocksToMarkdownOptions,
): string | null {
  if (options.includeBlockIds === false) return null;
  if (typeof block.id !== "string" || block.id.length === 0) return null;
  return `<!-- id:${sanitizeCommentToken(block.id)} -->`;
}

function isListBlockType(type: string): boolean {
  return (
    type === "bulletListItem" ||
    type === "numberedListItem" ||
    type === "checkListItem"
  );
}

function renderListBlock(
  block: MarkdownBlock,
  numberIndex: number,
  depth: number,
  options: BlocksToMarkdownOptions,
): string {
  const indent = depth * 2;
  const lines: string[] = [];
  const idComment = blockIdLine(block, options);
  if (idComment) {
    lines.push(indentLines(idComment, indent));
  }

  const inlineMd = serializeInline(inlineContentToMdast(block.content, options));
  let marker: string;
  if (block.type === "numberedListItem") {
    marker = `${numberIndex}. `;
  } else if (block.type === "checkListItem") {
    const checked = block.props?.checked === true;
    marker = checked ? "- [x] " : "- [ ] ";
  } else {
    marker = "- ";
  }

  const itemLine = inlineMd.length > 0 ? `${marker}${inlineMd}` : marker.trimEnd();
  lines.push(indentLines(itemLine, indent));

  const children = block.children ?? [];
  if (children.length > 0) {
    const childText = renderBlockList(children, depth + 1, options, true);
    if (childText.length > 0) {
      lines.push(childText);
    }
  }

  return lines.join("\n");
}

function renderSingleBlock(
  block: MarkdownBlock,
  options: BlocksToMarkdownOptions,
): string {
  const parts: string[] = [];
  const idComment = blockIdLine(block, options);
  if (idComment) {
    parts.push(idComment);
  }

  const props = block.props ?? {};

  switch (block.type) {
    case "paragraph": {
      const inline = serializeInline(inlineContentToMdast(block.content, options));
      parts.push(inline);
      break;
    }

    case "heading": {
      const rawLevel = typeof props.level === "number" ? props.level : 1;
      const depth = Math.min(Math.max(Math.round(rawLevel), 1), 3) as 1 | 2 | 3;
      const heading: Heading = {
        type: "heading",
        depth,
        children: inlineContentToMdast(block.content, options),
      };
      parts.push(serializeMdast(heading));
      break;
    }

    case "quote": {
      const blockquote: Blockquote = {
        type: "blockquote",
        children: [
          {
            type: "paragraph",
            children: inlineContentToMdast(block.content, options),
          },
        ],
      };
      parts.push(serializeMdast(blockquote));
      break;
    }

    case "callout": {
      const emoji =
        typeof props.emoji === "string" && props.emoji.trim().length > 0
          ? props.emoji.trim()
          : DEFAULT_CALLOUT_EMOJI;
      const inlineText = serializeInline(
        inlineContentToMdast(block.content, options),
      );
      const firstLine =
        inlineText.length > 0
          ? `> [!CALLOUT] ${emoji} ${inlineText.split("\n")[0]}`
          : `> [!CALLOUT] ${emoji}`;
      const restLines = inlineText
        .split("\n")
        .slice(1)
        .map((line) => (line.length > 0 ? `> ${line}` : ">"));
      parts.push([firstLine, ...restLines].join("\n"));
      break;
    }

    case "toggleListItem": {
      const summary = serializeInline(inlineContentToMdast(block.content, options));
      const children = block.children ?? [];
      if (children.length === 0) {
        parts.push(`<details>\n<summary>${summary}</summary>\n</details>`);
      } else {
        const inner = renderBlockList(children, 0, options, false);
        parts.push(`<details>\n<summary>${summary}</summary>\n\n${inner}\n\n</details>`);
      }
      // Children are already rendered inside <details>; return early.
      return parts.join("\n");
    }

    case "codeBlock": {
      const lang =
        typeof props.language === "string" && props.language.trim().length > 0
          ? props.language.trim()
          : null;
      const code: Code = {
        type: "code",
        lang,
        value: extractPlainText(block.content),
      };
      parts.push(serializeMdast(code));
      break;
    }

    case "divider": {
      const rule: ThematicBreak = { type: "thematicBreak" };
      parts.push(serializeMdast(rule));
      break;
    }

    case "table": {
      if (isTableContent(block.content) && block.content.rows.length > 0) {
        const tableRows: TableRow[] = block.content.rows.map((row) => ({
          type: "tableRow",
          children: row.cells.map((cell): MdastTableCell => {
            const cellInline = Array.isArray(cell)
              ? cell
              : cell && typeof cell === "object" && Array.isArray(cell.content)
                ? cell.content
                : [];
            return {
              type: "tableCell",
              children: inlineContentToMdast(cellInline, options),
            };
          }),
        }));
        const table: Table = { type: "table", children: tableRows };
        parts.push(serializeMdast(table));
      } else {
        parts.push(`<!-- keeper:block type=table -->`);
      }
      break;
    }

    case "image": {
      const url = typeof props.url === "string" ? props.url : "";
      const name =
        typeof props.name === "string" && props.name.length > 0
          ? props.name
          : typeof props.caption === "string"
            ? props.caption
            : "";
      const img: Image = { type: "image", url, alt: name };
      parts.push(serializeMdast({ type: "paragraph", children: [img] }));
      break;
    }

    case "video":
    case "file": {
      const url = typeof props.url === "string" ? props.url : "";
      const fallbackName = block.type === "video" ? "video" : "file";
      const name =
        typeof props.name === "string" && props.name.length > 0
          ? props.name
          : fallbackName;
      const link: Link = {
        type: "link",
        url,
        children: [{ type: "text", value: name }],
      };
      parts.push(serializeMdast({ type: "paragraph", children: [link] }));
      break;
    }

    case "database": {
      // KD-10: an inline database is a link to its database page.
      const databaseId = typeof props.databaseId === "string" ? props.databaseId : "";
      if (databaseId.length > 0) {
        const link: Link = {
          type: "link",
          url: `${PAGE_URL_PREFIX}${databaseId}`,
          children: [{ type: "text", value: lookupPageTitle(databaseId, options.pageTitles) }],
        };
        parts.push(serializeMdast({ type: "paragraph", children: [link] }));
      } else {
        parts.push(`<!-- keeper:block type=database -->`);
      }
      break;
    }

    case "columnList": {
      // KB-2: each column's blocks in turn, column by column (reading order).
      const lines = ["<!-- columns -->"];
      for (const column of block.children ?? []) {
        const width = typeof column.props?.width === "number" ? column.props.width : 1;
        lines.push("", width === 1 ? "<!-- column -->" : `<!-- column width=${width} -->`);
        const inner = renderBlockList(column.children ?? [], 0, options, false);
        if (inner.length > 0) lines.push("", inner);
      }
      lines.push("", "<!-- /columns -->");
      parts.push(lines.join("\n"));
      return parts.join("\n");
    }

    case "tableOfContents": {
      parts.push(TOC_MARKER);
      break;
    }

    case "button": {
      const label = typeof props.label === "string" ? props.label.replace(/[\]\r\n]/g, " ").trim().slice(0, 80) : "";
      parts.push(`[button: ${label || "Button"}]`);
      break;
    }

    case "piece": {
      // KQ-2: its kind and settings in a comment, which reads back as the same piece.
      const parsed = parsePiece(props.kind, props.spec);
      parts.push(parsed.ok ? pieceComment(parsed.piece) : `<!-- keeper:block type=piece -->`);
      break;
    }

    case "embed": {
      // KB-5: its link on its own line, marked; an unembeddable link is not echoed as one.
      const url = typeof props.url === "string" ? props.url : "";
      // The parser's own writing of the link: nothing in it can end the
      // autolink or the line (KB-5 review).
      const link = url.length > 0 && embedFor(url) ? canonicalLink(url) : null;
      parts.push(link ? `<!-- embed -->\n<${link}>` : `<!-- keeper:block type=embed -->`);
      break;
    }

    case "syncedBlock": {
      // KB-4: its content between markers naming it, or a note that the reader may not see it.
      const raw = typeof props.syncedId === "string" ? props.syncedId : "";
      const syncedId = /^syn_[0-9a-f]{32}$/.test(raw) ? raw : "";
      if (!syncedId || block.syncedAccess === "none" || !block.syncedContent) {
        parts.push(syncedId ? `<!-- synced ${syncedId} no-access -->\n\n<!-- /synced -->` : `<!-- keeper:block type=syncedBlock -->`);
      } else {
        const inner = renderBlockList(block.syncedContent, 0, { ...options, includeBlockIds: false }, false);
        parts.push(`<!-- synced ${syncedId} -->${inner.length > 0 ? `\n\n${inner}` : ""}\n\n<!-- /synced -->`);
      }
      return parts.join("\n");
    }

    case "equation": {
      // KB-3: `$$` fences around the LaTeX source.
      const latex = typeof props.latex === "string" ? props.latex : "";
      parts.push(serializeMdast({ type: "math", value: latex } satisfies MathBlock));
      break;
    }

    case "bookmark": {
      const raw = typeof props.url === "string" ? props.url : "";
      // As for an embed: a link whose raw text could end the autolink or the
      // line is not written as one (KB-5 review).
      const url = /^https?:\/\//i.test(raw) ? (canonicalLink(raw) ?? "") : "";
      if (url.length > 0) {
        parts.push(`<${url}>`);
      } else {
        parts.push(`<!-- keeper:block type=bookmark -->`);
      }
      break;
    }

    default: {
      parts.push(`<!-- keeper:block type=${sanitizeCommentToken(block.type)} -->`);
      break;
    }
  }

  // Non-list, non-toggle blocks with children: emit children after the block.
  const children = block.children ?? [];
  if (children.length > 0) {
    const childMd = renderBlockList(children, 0, options, false);
    if (childMd.length > 0) {
      parts.push("");
      parts.push(childMd);
    }
  }

  return parts.join("\n");
}

function renderBlockList(
  blocks: readonly MarkdownBlock[],
  depth: number,
  options: BlocksToMarkdownOptions,
  inListContext: boolean,
): string {
  const chunks: { text: string; isList: boolean }[] = [];
  let numberedCounter = 0;

  for (const block of blocks) {
    if (isListBlockType(block.type)) {
      if (block.type === "numberedListItem") {
        numberedCounter += 1;
      } else {
        numberedCounter = 0;
      }
      chunks.push({
        text: renderListBlock(block, numberedCounter, depth, options),
        isList: true,
      });
    } else {
      numberedCounter = 0;
      const rendered = renderSingleBlock(block, options);
      chunks.push({
        text: inListContext ? indentLines(rendered, depth * 2) : rendered,
        isList: false,
      });
    }
  }

  if (chunks.length === 0) return "";

  let output = chunks[0]!.text;
  for (let i = 1; i < chunks.length; i += 1) {
    const prev = chunks[i - 1]!;
    const curr = chunks[i]!;
    // Keep consecutive list items tight (single newline) so nested lists stay
    // grouped cleanly; separate non-list blocks with a blank line.
    const sep = prev.isList && curr.isList ? "\n" : "\n\n";
    output += sep + curr.text;
  }
  return output;
}

/**
 * Convert BlockNote JSON blocks to Keeper Markdown.
 *
 * By default every block is preceded by `<!-- id:<blockId> -->` so agents can
 * address individual blocks with `update_block` or `delete_block`.
 */
export function blocksToMarkdown(
  blocks: readonly MarkdownBlock[],
  options: BlocksToMarkdownOptions = {},
): string {
  return renderBlockList(blocks, 0, options, false);
}

// ---------------------------------------------------------------------------
// Markdown → Blocks
// ---------------------------------------------------------------------------

function mergeTextStyles(
  base: MarkdownTextStyles,
  extra: Partial<MarkdownTextStyles>,
): MarkdownTextStyles {
  const out: MarkdownTextStyles = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (v === true) out[k] = true;
  }
  return out;
}

function phrasingToInline(
  nodes: readonly PhrasingContent[],
  inheritedStyles: MarkdownTextStyles = {},
): MarkdownInlineContent[] {
  const out: MarkdownInlineContent[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case "inlineMath": {
        // KB-3: `$…$` is an equation unless it starts or ends with a space,
        // as in "$5 and $10" (Pandoc's rule): that stays text.
        if (node.value.length > 0 && node.value.trim() === node.value) {
          out.push({ type: "inlineEquation", props: { latex: node.value } });
        } else {
          out.push({ type: "text", text: `$${node.value}$`, styles: { ...inheritedStyles } });
        }
        break;
      }
      case "text": {
        if (node.value.length > 0) {
          out.push({
            type: "text",
            text: node.value,
            styles: { ...inheritedStyles },
          });
        }
        break;
      }

      case "break": {
        out.push({
          type: "text",
          text: "\n",
          styles: { ...inheritedStyles },
        });
        break;
      }

      case "inlineCode": {
        out.push({
          type: "text",
          text: node.value,
          styles: mergeTextStyles(inheritedStyles, { code: true }),
        });
        break;
      }

      case "strong": {
        out.push(
          ...phrasingToInline(
            node.children,
            mergeTextStyles(inheritedStyles, { bold: true }),
          ),
        );
        break;
      }

      case "emphasis": {
        out.push(
          ...phrasingToInline(
            node.children,
            mergeTextStyles(inheritedStyles, { italic: true }),
          ),
        );
        break;
      }

      case "delete": {
        out.push(
          ...phrasingToInline(
            node.children,
            mergeTextStyles(inheritedStyles, { strike: true }),
          ),
        );
        break;
      }

      case "link": {
        if (node.url.startsWith(PAGE_URL_PREFIX)) {
          const pageId = node.url.slice(PAGE_URL_PREFIX.length);
          out.push({
            type: "pageLink",
            props: { pageId },
          });
        } else {
          const inner = phrasingToInline(node.children, inheritedStyles);
          const linkTextNodes: MarkdownInlineText[] = [];
          for (const item of inner) {
            if (item.type === "text") {
              linkTextNodes.push(item as MarkdownInlineText);
            }
          }
          if (linkTextNodes.length === 0) {
            linkTextNodes.push({
              type: "text",
              text: node.url,
              styles: { ...inheritedStyles },
            });
          }
          out.push({
            type: "link",
            href: node.url,
            content: linkTextNodes,
          });
        }
        break;
      }

      case "image": {
        // Inline image inside a paragraph: represent as a link to its URL.
        out.push({
          type: "link",
          href: node.url,
          content: [
            {
              type: "text",
              text: node.alt ?? node.url,
              styles: { ...inheritedStyles },
            },
          ],
        });
        break;
      }

      case "html": {
        // Ignore inline HTML comments like <!-- id:... -->; keep other literal text.
        const trimmed = node.value.trim();
        if (!ID_COMMENT_RE.test(trimmed) && !PLACEHOLDER_COMMENT_RE.test(trimmed)) {
          out.push({
            type: "text",
            text: node.value,
            styles: { ...inheritedStyles },
          });
        }
        break;
      }

      default:
        break;
    }
  }

  return out;
}

function parseInlineMarkdown(md: string): MarkdownInlineContent[] {
  const trimmed = md.trim();
  if (trimmed.length === 0) return [];
  const tree = fromMarkdown(trimmed, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  const first = tree.children[0];
  if (first && first.type === "paragraph") {
    return phrasingToInline(first.children);
  }
  return [{ type: "text", text: trimmed, styles: {} }];
}

function isStandaloneBookmarkParagraph(para: Paragraph): string | null {
  if (para.children.length !== 1) return null;
  const sole = para.children[0]!;
  if (sole.type !== "link") return null;
  if (!/^https?:\/\//i.test(sole.url)) return null;
  if (sole.children.length !== 1) return null;
  const textChild = sole.children[0]!;
  if (textChild.type !== "text") return null;
  if (textChild.value !== sole.url) return null;
  return sole.url;
}

function isStandaloneImageParagraph(
  para: Paragraph,
): { url: string; name: string } | null {
  if (para.children.length !== 1) return null;
  const sole = para.children[0]!;
  if (sole.type !== "image") return null;
  return { url: sole.url, name: sole.alt ?? "" };
}

function isStandaloneFileOrVideoParagraph(
  para: Paragraph,
): { kind: "video" | "file"; url: string; name: string } | null {
  if (para.children.length !== 1) return null;
  const sole = para.children[0]!;
  if (sole.type !== "link") return null;
  if (!sole.url.startsWith(FILE_URL_PREFIX)) return null;
  const name = sole.children
    .map((c) => (c.type === "text" ? c.value : ""))
    .join("");
  const kind = VIDEO_EXT_RE.test(name) ? "video" : "file";
  return { kind, url: sole.url, name };
}

function tryParseCallout(
  blockquote: Blockquote,
  genId: () => string,
): MarkdownBlock | null {
  const first = blockquote.children[0];
  if (!first || first.type !== "paragraph" || first.children.length === 0) {
    return null;
  }
  const firstChild = first.children[0];
  if (!firstChild || firstChild.type !== "text") return null;

  const calloutMatch = /^\[!CALLOUT\](?:[ \t]+|$)/i.exec(firstChild.value);
  if (!calloutMatch) return null;

  let rest = firstChild.value.slice(calloutMatch[0].length);
  let emoji = DEFAULT_CALLOUT_EMOJI;
  const emojiMatch = EMOJI_PREFIX_RE.exec(rest);
  if (emojiMatch && emojiMatch[1]) {
    emoji = emojiMatch[1];
    rest = rest.slice(emojiMatch[0].length);
  }

  const remainingPhrasing: PhrasingContent[] = [];
  if (rest.length > 0) {
    remainingPhrasing.push({ type: "text", value: rest });
  }
  remainingPhrasing.push(...first.children.slice(1));

  const extraChildren =
    blockquote.children.length > 1
      ? mdastNodesToBlocks(blockquote.children.slice(1), genId)
      : [];

  return {
    id: genId(),
    type: "callout",
    props: { emoji },
    content: phrasingToInline(remainingPhrasing),
    children: extraChildren,
  };
}

function parseDetailsBlock(
  htmlValue: string,
  genId: () => string,
): MarkdownBlock | null {
  const match =
    /^<details>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)<\/details>\s*$/i.exec(
      htmlValue.trim(),
    );
  if (!match) return null;

  const summaryRaw = match[1] ?? "";
  const bodyRaw = (match[2] ?? "").trim();

  const children = bodyRaw.length > 0 ? markdownToBlocks(bodyRaw, { idGenerator: genId }) : [];

  return {
    id: genId(),
    type: "toggleListItem",
    props: {},
    content: parseInlineMarkdown(summaryRaw),
    children,
  };
}

function parseDetailsOpenTag(
  htmlValue: string,
): { summary: string; trailing: string } | null {
  const trimmed = htmlValue.trim();
  if (!/^<details>/i.test(trimmed)) return null;
  if (/<\/details>\s*$/i.test(trimmed)) return null;

  const afterOpen = trimmed.replace(/^<details>\s*/i, "");
  const summaryMatch = /^<summary>([\s\S]*?)<\/summary>([\s\S]*)$/i.exec(
    afterOpen,
  );
  if (summaryMatch) {
    return {
      summary: summaryMatch[1] ?? "",
      trailing: (summaryMatch[2] ?? "").trim(),
    };
  }
  return { summary: "", trailing: afterOpen.trim() };
}

function listItemToBlock(
  item: ListItem,
  ordered: boolean,
  genId: () => string,
): MarkdownBlock {
  let type: string;
  const props: Record<string, unknown> = {};

  if (ordered) {
    type = "numberedListItem";
  } else if (typeof item.checked === "boolean") {
    type = "checkListItem";
    props.checked = item.checked;
  } else {
    type = "bulletListItem";
  }

  let content: MarkdownInlineContent[] = [];
  const childNodes: RootContent[] = [];

  for (let i = 0; i < item.children.length; i += 1) {
    const child = item.children[i]!;
    if (i === 0 && child.type === "paragraph") {
      content = phrasingToInline(child.children);
    } else {
      childNodes.push(child);
    }
  }

  return {
    id: genId(),
    type,
    props,
    content,
    children: mdastNodesToBlocks(childNodes, genId),
  };
}

function emptyParagraph(genId: () => string): MarkdownBlock {
  return { id: genId(), type: "paragraph", props: {}, content: [], children: [] };
}

/** `[toc]` alone in a paragraph: a table of contents (KB-2). */
function isTocParagraph(para: Paragraph): boolean {
  if (para.children.length !== 1) return false;
  const only = para.children[0]!;
  return only.type === "text" && only.value.trim().toLowerCase() === TOC_MARKER;
}

function mdastNodesToBlocks(
  nodes: readonly RootContent[],
  genId: () => string,
): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;

    switch (node.type) {
      case "html": {
        const htmlNode = node as Html;
        const trimmed = htmlNode.value.trim();

        // Ignore block id comments and unknown block placeholders on input.
        if (ID_COMMENT_RE.test(trimmed) || PLACEHOLDER_COMMENT_RE.test(trimmed)) {
          break;
        }

        // KB-5: <!-- embed --> before a link on its own line: an embed when the
        // link is on the allow-list, else the bookmark it would have been.
        if (EMBED_MARKER_RE.test(trimmed)) {
          const next = nodes[i + 1];
          const url = next && next.type === "paragraph" ? isStandaloneBookmarkParagraph(next) : null;
          if (url) {
            i += 1;
            const target = embedFor(url);
            blocks.push(
              target
                ? { id: genId(), type: "embed", props: { url, provider: target.provider, embedUrl: target.embedUrl, height: 0, title: "" }, children: [] }
                : { id: genId(), type: "bookmark", props: { url, title: "", description: "", siteName: "" }, children: [] },
            );
          }
          break;
        }

        // KQ-2: <!-- piece goal {…} -->, when what it says is a piece's.
        const piece = PIECE_RE.exec(trimmed);
        if (piece) {
          const parsed = parsePiece(piece[1], piece[2]);
          if (parsed.ok) blocks.push({ id: genId(), type: "piece", props: pieceProps(parsed.piece), children: [] });
          break;
        }

        // KB-4: <!-- synced syn_… --> … <!-- /synced --> is a reference to
        // that synced block; what is between is its content, not this page's,
        // and is skipped (edit a synced block's content in the app).
        const synced = SYNCED_OPEN_RE.exec(trimmed);
        if (synced) {
          let j = i + 1;
          while (j < nodes.length) {
            const candidate = nodes[j]!;
            if (candidate.type === "html" && SYNCED_CLOSE_RE.test(candidate.value.trim())) break;
            j += 1;
          }
          i = j;
          blocks.push({ id: genId(), type: "syncedBlock", props: { syncedId: synced[1] }, children: [] });
          break;
        }
        if (SYNCED_CLOSE_RE.test(trimmed)) break;

        // KB-2: <!-- columns --> … <!-- column --> … <!-- /columns -->.
        if (COLUMNS_OPEN_RE.test(trimmed)) {
          const groups: { width: number; nodes: RootContent[] }[] = [];
          let loose: RootContent[] = [];
          let j = i + 1;
          for (; j < nodes.length; j += 1) {
            const candidate = nodes[j]!;
            const cTrim = candidate.type === "html" ? candidate.value.trim() : "";
            if (COLUMNS_CLOSE_RE.test(cTrim)) break;
            // Columns do not nest (a column never holds a columnList): an
            // inner open marker is dropped, so this never recurses on itself.
            if (COLUMNS_OPEN_RE.test(cTrim)) continue;
            const column = COLUMN_RE.exec(cTrim);
            if (column) {
              const width = column[1] ? Number(column[1]) : 1;
              groups.push({ width: Number.isFinite(width) && width > 0 ? width : 1, nodes: [] });
              continue;
            }
            if (groups.length === 0) loose.push(candidate);
            else groups[groups.length - 1]!.nodes.push(candidate);
          }
          i = j;
          // Blocks before the first column marker are kept, ahead of the layout.
          blocks.push(...mdastNodesToBlocks(loose, genId));
          loose = [];
          const columns = groups.map((g) => {
            const children = mdastNodesToBlocks(g.nodes, genId);
            return {
              id: genId(),
              type: "column",
              props: { width: g.width },
              // A column holds at least one block.
              children: children.length > 0 ? children : [emptyParagraph(genId)],
            };
          });
          if (columns.length >= 2) {
            blocks.push({ id: genId(), type: "columnList", props: {}, children: columns });
          } else {
            // A layout needs two columns; one column is just its blocks.
            for (const column of columns) blocks.push(...column.children);
          }
          break;
        }
        // A stray column marker outside a layout carries nothing.
        if (COLUMN_RE.test(trimmed) || COLUMNS_CLOSE_RE.test(trimmed)) {
          break;
        }

        // Single-node <details>...</details>
        const completeToggle = parseDetailsBlock(trimmed, genId);
        if (completeToggle) {
          blocks.push(completeToggle);
          break;
        }

        // Multi-node <details><summary>...</summary> ... </details>
        const openDetails = parseDetailsOpenTag(trimmed);
        if (openDetails) {
          const innerNodes: RootContent[] = [];
          let depth = 1;
          let j = i + 1;
          while (j < nodes.length && depth > 0) {
            const candidate = nodes[j]!;
            if (candidate.type === "html") {
              const cTrim = candidate.value.trim();
              if (/^<details>/i.test(cTrim) && !/<\/details>\s*$/i.test(cTrim)) {
                depth += 1;
                innerNodes.push(candidate);
              } else if (/^<\/details>\s*$/i.test(cTrim)) {
                depth -= 1;
                if (depth > 0) innerNodes.push(candidate);
              } else {
                innerNodes.push(candidate);
              }
            } else {
              innerNodes.push(candidate);
            }
            j += 1;
          }
          i = j - 1;

          const children: MarkdownBlock[] = [];
          if (openDetails.trailing.length > 0) {
            children.push(
              ...markdownToBlocks(openDetails.trailing, { idGenerator: genId }),
            );
          }
          children.push(...mdastNodesToBlocks(innerNodes, genId));

          blocks.push({
            id: genId(),
            type: "toggleListItem",
            props: {},
            content: parseInlineMarkdown(openDetails.summary),
            children,
          });
          break;
        }

        // Fallback: preserve unrecognized raw HTML as a paragraph.
        if (trimmed.length > 0) {
          blocks.push({
            id: genId(),
            type: "paragraph",
            props: {},
            content: [{ type: "text", text: trimmed, styles: {} }],
            children: [],
          });
        }
        break;
      }

      case "heading": {
        const level = Math.min(Math.max(node.depth, 1), 3);
        blocks.push({
          id: genId(),
          type: "heading",
          props: { level },
          content: phrasingToInline(node.children),
          children: [],
        });
        break;
      }

      case "paragraph": {
        // KB-6: `[button: label]` makes a button with that label and no actions.
        const only = node.children.length === 1 && node.children[0]!.type === "text" ? BUTTON_RE.exec((node.children[0] as Text).value.trim()) : null;
        if (only) {
          blocks.push({ id: genId(), type: "button", props: { label: only[1]!.trim() || "Button", actions: "" }, children: [] });
          break;
        }
        if (isTocParagraph(node)) {
          blocks.push({ id: genId(), type: "tableOfContents", props: {}, children: [] });
          break;
        }
        const img = isStandaloneImageParagraph(node);
        if (img) {
          blocks.push({
            id: genId(),
            type: "image",
            props: { url: img.url, name: img.name, caption: "" },
            children: [],
          });
          break;
        }

        const fileOrVideo = isStandaloneFileOrVideoParagraph(node);
        if (fileOrVideo) {
          blocks.push({
            id: genId(),
            type: fileOrVideo.kind,
            props: { url: fileOrVideo.url, name: fileOrVideo.name, caption: "" },
            children: [],
          });
          break;
        }

        const bookmarkUrl = isStandaloneBookmarkParagraph(node);
        if (bookmarkUrl) {
          blocks.push({
            id: genId(),
            type: "bookmark",
            props: {
              url: bookmarkUrl,
              title: "",
              description: "",
              siteName: "",
            },
            children: [],
          });
          break;
        }

        blocks.push({
          id: genId(),
          type: "paragraph",
          props: {},
          content: phrasingToInline(node.children),
          children: [],
        });
        break;
      }

      case "list": {
        const listNode = node as List;
        const ordered = Boolean(listNode.ordered);
        for (const item of listNode.children) {
          blocks.push(listItemToBlock(item, ordered, genId));
        }
        break;
      }

      case "blockquote": {
        const callout = tryParseCallout(node, genId);
        if (callout) {
          blocks.push(callout);
          break;
        }

        const first = node.children[0];
        if (first && first.type === "paragraph") {
          blocks.push({
            id: genId(),
            type: "quote",
            props: {},
            content: phrasingToInline(first.children),
            children:
              node.children.length > 1
                ? mdastNodesToBlocks(node.children.slice(1), genId)
                : [],
          });
        } else {
          blocks.push({
            id: genId(),
            type: "quote",
            props: {},
            content: [],
            children: mdastNodesToBlocks(node.children, genId),
          });
        }
        break;
      }

      case "math": {
        blocks.push({ id: genId(), type: "equation", props: { latex: node.value }, children: [] });
        break;
      }

      case "code": {
        blocks.push({
          id: genId(),
          type: "codeBlock",
          props: { language: node.lang ?? "text" },
          content: [{ type: "text", text: node.value, styles: {} }],
          children: [],
        });
        break;
      }

      case "thematicBreak": {
        blocks.push({
          id: genId(),
          type: "divider",
          props: {},
          children: [],
        });
        break;
      }

      case "table": {
        const maxCols = node.children.reduce(
          (max, row) => Math.max(max, row.children.length),
          0,
        );
        blocks.push({
          id: genId(),
          type: "table",
          props: {},
          content: {
            type: "tableContent",
            columnWidths: Array.from({ length: maxCols }, () => undefined),
            headerRows: 1,
            rows: node.children.map((row) => ({
              cells: row.children.map((cell) => phrasingToInline(cell.children)),
            })),
          },
          children: [],
        });
        break;
      }

      default:
        break;
    }
  }

  return blocks;
}

/**
 * Convert Keeper Markdown to BlockNote JSON blocks.
 *
 * `<!-- id:... -->` comments on input are ignored and every returned block
 * receives a fresh id.
 */
export function markdownToBlocks(
  markdown: string,
  options: MarkdownToBlocksOptions = {},
): MarkdownBlock[] {
  const genId = options.idGenerator ?? defaultIdGenerator;
  const tree = fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  return mdastNodesToBlocks(tree.children, genId);
}
