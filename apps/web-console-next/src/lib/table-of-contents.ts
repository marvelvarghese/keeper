// The table of contents block (KB-2): the page's headings, levels 1 to 3, in
// reading order, as plain data the block renders as links. Pure, so it is
// unit tested without an editor.

export interface TocEntry {
  /** The heading block's id: the link scrolls to it. */
  id: string;
  level: 1 | 2 | 3;
  text: string;
}

type Loose = Record<string, unknown>;

function isRecord(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Plain text of a block's inline content (text runs, links, mentions' labels aside). */
function inlinePlainText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(inlinePlainText).join("");
  if (!isRecord(content)) return "";
  if (typeof content.text === "string") return content.text;
  if ("content" in content) return inlinePlainText(content.content);
  return "";
}

/**
 * Every heading of level 1 to 3 in `blocks`, depth first (so a heading in a
 * column or a toggle is found where it is read), with its text trimmed. An
 * empty heading is left out: it would be a link with no words.
 */
export function tableOfContents(blocks: unknown): TocEntry[] {
  const out: TocEntry[] = [];
  const visit = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const block of list) {
      if (!isRecord(block)) continue;
      if (block.type === "heading" && typeof block.id === "string") {
        const props = isRecord(block.props) ? block.props : {};
        const level = props.level;
        const text = inlinePlainText(block.content).trim();
        if ((level === 1 || level === 2 || level === 3) && text.length > 0) {
          out.push({ id: block.id, level, text });
        }
      }
      visit(block.children);
    }
  };
  visit(blocks);
  return out;
}

/** The left indent of an entry, 12px per level below the page's top level of heading. */
export function tocIndent(entry: TocEntry, entries: readonly TocEntry[]): number {
  const top = entries.reduce((min, e) => Math.min(min, e.level), 3);
  return (entry.level - top) * 12;
}
