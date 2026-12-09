import type { BlockRow } from "@saas/db/pages";

// The projection: a BlockNote document (a tree of blocks) flattened into the
// rows of `kp_blocks`. Depth-first, so `position` is reading order across the
// whole page; `parentId` and `depth` keep the nesting.
//
// Blocks are read structurally (`unknown` in, plain rows out) rather than
// through BlockNote's schema generics: the projection must not break because
// a newer editor wrote a block type this worker has never heard of.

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
  // A link, or any custom inline node that wraps further inline content.
  if ("content" in content) return inlineText(content.content);
  return "";
}

/**
 * Flatten a BlockNote document into projection rows.
 *
 * Every row needs an id that is unique within the page (the table's primary
 * key). The editor keeps ids unique, but two people splitting the same block
 * at the same moment can leave a duplicate in the merged document until one of
 * their editors repairs it — so a repeated or missing id is disambiguated
 * here rather than allowed to fail the whole merge.
 */
export function projectBlocks(document: unknown): BlockRow[] {
  const rows: BlockRow[] = [];
  const seen = new Set<string>();

  const visit = (blocks: unknown, parentId: string | null, depth: number): void => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const position = rows.length;
      let id = typeof block.id === "string" && block.id.length > 0 ? block.id : `block-${position}`;
      if (seen.has(id)) id = `${id}~${position}`;
      seen.add(id);

      rows.push({
        id,
        parentId,
        position,
        depth,
        type: typeof block.type === "string" && block.type.length > 0 ? block.type : "unknown",
        props: isRecord(block.props) ? block.props : {},
        text: inlineText(block.content),
      });
      visit(block.children, id, depth + 1);
    }
  };

  visit(document, null, 0);
  return rows;
}
