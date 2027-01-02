import type { BlockRow } from "@saas/db/pages";
import { dateMentionText, parseReminder, reminderDueAt } from "@saas/blocks/reminders";
import { parsePiece } from "@saas/contracts/pieces";

// The projection: a BlockNote document (a tree of blocks) flattened into the
// rows of `kp_blocks`. Depth-first, so `position` is reading order across the
// whole page; `parentId` and `depth` keep the nesting.
//
// Blocks are read structurally (`unknown` in, plain rows out) rather than
// through BlockNote's schema generics, so a block shaped a little differently
// than expected still becomes a row. What arrives here is what the server
// editor could read, though: a node type its schema does not know is NOT in
// the blocks it returns, so it has no row. It is still in the stored document
// (the projection is built from a copy, see `projectState` in merge.ts).

type Loose = Record<string, unknown>;

function isRecord(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Plain text of BlockNote inline content: styled text, links, table cells. */
export function inlineText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(inlineText).join("");
  if (!isRecord(content)) return "";

  if (content.type === "tableContent" && Array.isArray(content.rows)) {
    return content.rows
      .map((row) => {
        const cells = isRecord(row) && Array.isArray(row.cells) ? row.cells : [];
        // A cell is either bare inline content or `{ type: "tableCell", content }`.
        return cells.map((cell) => inlineText(isRecord(cell) && "content" in cell ? cell.content : cell)).join("\t");
      })
      .join("\n");
  }
  if (typeof content.text === "string") return content.text;
  // KB-7: a date mention reads as its date, so search finds "2026-12-24".
  if (content.type === "dateMention") {
    return isRecord(content.props) ? dateMentionText(content.props) : "";
  }
  // KB-3: an inline equation reads as its LaTeX source, so search finds it.
  if (content.type === "inlineEquation") {
    return isRecord(content.props) && typeof content.props.latex === "string" ? content.props.latex : "";
  }
  // A link, or any custom inline node that wraps further inline content.
  if ("content" in content) return inlineText(content.content);
  return "";
}

/** Collect `pageLink` inline node pageIds referenced inside a block's content. */
export function extractPageLinks(content: unknown): string[] {
  return extractInlineProps(content, "pageLink", "pageId");
}

/** A Keeper page URL: `/w/<workspace>/p/pg_<32 hex>`, with or without an origin. */
const PAGE_HREF_RE = /\/p\/(pg_[0-9a-f]{32})(?:[/?#]|$)/;

/**
 * KS-1: the pages a block's inline links point to by URL (the sub-page link
 * the editor inserts), distinct and in order.
 */
export function extractLinkedPages(content: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isRecord(node)) return;
    if (node.type === "link" && typeof node.href === "string") {
      const m = PAGE_HREF_RE.exec(node.href);
      if (m && !out.includes(m[1]!)) out.push(m[1]!);
    }
    if (node.type === "tableContent" && Array.isArray(node.rows)) {
      for (const row of node.rows) {
        if (isRecord(row) && Array.isArray(row.cells)) {
          for (const cell of row.cells) walk(isRecord(cell) && "content" in cell ? cell.content : cell);
        }
      }
      return;
    }
    if ("content" in node) walk(node.content);
  };
  walk(content);
  return out;
}

/** Collect the people a block's content mentions (`mention` inline nodes' userIds, KC-8). */
export function extractMentions(content: unknown): string[] {
  return extractInlineProps(content, "mention", "userId");
}

/** The distinct, non-empty `prop` of every `type` inline node in a block's content, in order. */
function extractInlineProps(content: unknown, type: string, prop: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isRecord(node)) return;

    if (node.type === type && isRecord(node.props)) {
      const value = node.props[prop];
      if (typeof value === "string" && value.length > 0 && !seen.has(value)) {
        seen.add(value);
        out.push(value);
      }
      return;
    }

    if (node.type === "tableContent" && Array.isArray(node.rows)) {
      for (const row of node.rows) {
        if (isRecord(row) && Array.isArray(row.cells)) {
          for (const cell of row.cells) {
            walk(isRecord(cell) && "content" in cell ? cell.content : cell);
          }
        }
      }
      return;
    }

    if ("content" in node) walk(node.content);
  };

  walk(content);
  return out;
}

/** Every inline node of `type` in a block's content, table cells included, in order. */
function inlineNodes(content: unknown, type: string): Loose[] {
  const out: Loose[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const n of node) walk(n);
      return;
    }
    if (!isRecord(node)) return;
    if (node.type === type) {
      out.push(node);
      return;
    }
    if (node.type === "tableContent" && Array.isArray(node.rows)) {
      for (const row of node.rows) {
        if (isRecord(row) && Array.isArray(row.cells)) for (const cell of row.cells) walk(isRecord(cell) && "content" in cell ? cell.content : cell);
      }
      return;
    }
    if ("content" in node) walk(node.content);
  };
  walk(content);
  return out;
}

/** KB-7: the reminders set on a block's date mentions: `{ id, userId, dueAt }`, well formed only. */
export function extractReminders(content: unknown): Array<{ id: string; userId: string; dueAt: string }> {
  const out: Array<{ id: string; userId: string; dueAt: string }> = [];
  for (const node of inlineNodes(content, "dateMention")) {
    const props = isRecord(node.props) ? node.props : {};
    const reminder = parseReminder(props.reminder);
    const dueAt = reminder ? reminderDueAt(props.date, reminder) : null;
    if (reminder && dueAt && !out.some((r) => r.id === reminder.id)) out.push({ id: reminder.id, userId: reminder.userId, dueAt });
  }
  return out;
}

/** How many `type` inline nodes a block's content holds, table cells included. */
/** KQ-2: the name somebody gave a piece, or nothing. */
function pieceLabel(props: Loose): string {
  const parsed = parsePiece(props.kind, props.spec);
  return parsed.ok ? (parsed.piece.label ?? "") : "";
}

function countInline(content: unknown, type: string): number {
  if (Array.isArray(content)) return content.reduce((n: number, item) => n + countInline(item, type), 0);
  if (!isRecord(content)) return 0;
  if (content.type === type) return 1;
  if (content.type === "tableContent" && Array.isArray(content.rows)) {
    let n = 0;
    for (const row of content.rows) {
      if (isRecord(row) && Array.isArray(row.cells)) {
        for (const cell of row.cells) n += countInline(isRecord(cell) && "content" in cell ? cell.content : cell, type);
      }
    }
    return n;
  }
  return "content" in content ? countInline(content.content, type) : 0;
}

/**
 * Flatten a BlockNote document into projection rows.
 *
 * Every row needs an id that is unique within the page (the table's primary
 * key). The editor keeps ids unique, but two people splitting the same block
 * at the same moment can leave a duplicate in the merged document until one of
 * their editors repairs it — so a repeated or missing id is disambiguated
 * here rather than allowed to fail the whole merge. The made-up id is checked
 * against every id already used, so it cannot itself collide with a block
 * that really is called that.
 */
export function projectBlocks(document: unknown): BlockRow[] {
  const rows: BlockRow[] = [];
  const seen = new Set<string>();

  const visit = (blocks: unknown, parentId: string | null, depth: number): void => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const position = rows.length;
      const given = typeof block.id === "string" && block.id.length > 0 ? block.id : `block-${position}`;
      let id = given;
      for (let n = 0; seen.has(id); n++) id = n === 0 ? `${given}~${position}` : `${given}~${position}~${n}`;
      seen.add(id);

      const baseProps = isRecord(block.props) ? { ...block.props } : {};
      const pageLinks = extractPageLinks(block.content);
      if (pageLinks.length > 0) {
        baseProps.pageLinks = pageLinks;
      }
      const mentions = extractMentions(block.content);
      if (mentions.length > 0) {
        baseProps.mentions = mentions;
      }
      // KB-3: how many inline equations the block holds (the schema version a page needs).
      const inlineEquations = countInline(block.content, "inlineEquation");
      if (inlineEquations > 0) {
        baseProps.inlineEquations = inlineEquations;
      }
      // KB-7: date mentions (the schema version a page needs) and their reminders.
      const dateMentions = countInline(block.content, "dateMention");
      if (dateMentions > 0) {
        baseProps.dateMentions = dateMentions;
        const reminders = extractReminders(block.content);
        if (reminders.length > 0) baseProps.reminders = reminders;
      }
      const linkedPages = extractLinkedPages(block.content);
      if (linkedPages.length > 0) {
        baseProps.linkedPages = linkedPages;
      }

      rows.push({
        id,
        parentId,
        position,
        depth,
        type: typeof block.type === "string" && block.type.length > 0 ? block.type : "unknown",
        props: baseProps,
        // KB-3: a block equation's text is its LaTeX source.
        text:
          block.type === "equation" && typeof baseProps.latex === "string"
            ? baseProps.latex
            : // KB-5: an embed reads as its title and link, so search finds it.
              block.type === "embed"
              ? [baseProps.title, baseProps.url].filter((v) => typeof v === "string" && v.length > 0).join(" ")
              : // KB-6: a button reads as its label.
                block.type === "button" && typeof baseProps.label === "string"
                ? baseProps.label
                : // KQ-2: a piece reads as its name.
                  block.type === "piece"
                  ? pieceLabel(baseProps)
                  : inlineText(block.content),
      });
      visit(block.children, id, depth + 1);
    }
  };

  visit(document, null, 0);
  return rows;
}
