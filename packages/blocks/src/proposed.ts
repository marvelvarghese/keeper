// What the chat may propose to write on a page (keeper-chat KH-4). A page can
// tell the model what to write, so what it writes is held to a closed set of
// blocks (the contract's ProposedBlock): words and their look. A link is its
// words, an image its name, a mention or an embed nothing but text: none of it
// leads anywhere, loads anything, or tells anyone. The member is shown these
// same blocks, and they are what is written.

import { PROPOSED_TEXT_BLOCKS, type ProposedBlock, type ProposedText } from "@saas/contracts/chat";
import { markdownToBlocks, type MarkdownBlock, type MarkdownTableContent } from "./markdown.js";
import { assertSafeBlockTree, MarkdownLimitError } from "./markdown-guard.js";
import { parse, pieces } from "./unlinked.js";

const TEXT_BLOCKS: ReadonlySet<string> = new Set(PROPOSED_TEXT_BLOCKS);
const STYLES = ["bold", "italic", "strike", "underline", "code"] as const;
const EMOJI_RE = /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]{0,8}$/u;
const LANGUAGE_RE = /^[\w+#.-]{1,30}$/;
/** Drawn as a diagram on the page, where the member was shown its code. */
const DRAWN = /^\s*mermaid\s*$/i;
/** What a block's settings are when nobody chose any. Others would be lost by a replacement. */
const UNSET: Record<string, unknown> = { textColor: "default", backgroundColor: "default", textAlignment: "left", isToggleable: false, start: 1, colspan: 1, rowspan: 1 };
/** Each may start an equation, which the parser looks for the end of. */
const DOLLARS_MAX = 200;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

// What takes no room or turns the text around: it would be written and not
// seen, to be read by the next model, or read otherwise than it is.
const UNSEEN_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/u;
/** The flags of England, Scotland and Wales, the only ones spelled with letters that cannot be seen. */
const FLAG_RE = /(\u{1f3f4}(?:\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073}))\u{e007f})/u;
const JOINER_RE = /^[\u200c\u200d]$/;
const VARIANT_RE = /^[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]$/u;
/** What a joiner stands after, in words of many scripts and in emoji. */
const JOINS_RE = /[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f]$/u;
/** What has a variant: an emoji, a keycap, a kanji. */
const VARIES_RE = /[\p{Extended_Pictographic}\p{Script=Han}0-9#*]$/u;

/** Text with nothing in it that cannot be seen. One joiner or variant stays where it changes what is. */
export function seen(text: string): string {
  if (text.search(UNSEEN_RE) < 0) return text;
  let out = "";
  for (const [i, piece] of text.split(FLAG_RE).entries()) {
    if (i % 2 === 1) out += piece;
    else
      for (const mark of piece) {
        // After what is kept, not after what was: else two kinds in turn would all stay.
        const last = out.slice(-2);
        if (mark.search(UNSEEN_RE) < 0 || (JOINER_RE.test(mark) && JOINS_RE.test(last)) || (VARIANT_RE.test(mark) && VARIES_RE.test(last))) out += mark;
      }
  }
  return out;
}

const words = (text: string): ProposedText[] => (text ? [{ type: "text", text, styles: {} }] : []);

function texts(content: unknown): ProposedText[] {
  if (typeof content === "string") return words(content);
  if (!Array.isArray(content)) return [];
  return content.flatMap((raw): ProposedText[] => {
    const item = record(raw);
    if (item.type === "text" && typeof item.text === "string") {
      const styles = record(item.styles);
      return item.text ? [{ type: "text", text: item.text, styles: Object.fromEntries(STYLES.filter((s) => styles[s] === true).map((s) => [s, true])) }] : [];
    }
    if (item.type === "link") return texts(item.content);
    const props = record(item.props);
    if (item.type === "inlineEquation" && typeof props.latex === "string") return words(`$${props.latex}$`);
    return [];
  });
}

const cellOf = (cell: unknown): ProposedText[] => texts(Array.isArray(cell) ? cell : record(cell).content);

/** Blocks as the closed set has them. Lossy for any others: see `onlyWords`. */
export function proposed(blocks: readonly MarkdownBlock[]): ProposedBlock[] {
  return blocks.flatMap((block): ProposedBlock[] => {
    const children = proposed(block.children ?? []);
    const props = block.props ?? {};
    if (TEXT_BLOCKS.has(block.type)) {
      const { level, checked, language, emoji } = props;
      return [
        {
          type: block.type as (typeof PROPOSED_TEXT_BLOCKS)[number],
          props: {
            ...(block.type === "heading" ? { level: level === 1 || level === 2 ? level : 3 } : {}),
            ...(block.type === "checkListItem" ? { checked: checked === true } : {}),
            ...(block.type === "codeBlock" ? { language: typeof language === "string" && LANGUAGE_RE.test(language) && !DRAWN.test(language) ? language : "text" } : {}),
            ...(block.type === "callout" && typeof emoji === "string" && EMOJI_RE.test(emoji) ? { emoji } : {}),
          },
          content: texts(block.content),
          children,
        },
      ];
    }
    if (block.type === "divider") return [{ type: "divider" }, ...children];
    if (block.type === "table") {
      const { headerRows, rows } = record(block.content) as unknown as MarkdownTableContent;
      return Array.isArray(rows) ? [{ type: "table", content: { type: "tableContent", ...(headerRows ? { headerRows: 1 } : {}), rows: rows.map((row) => ({ cells: row.cells.map(cellOf) })) } }, ...children] : children;
    }
    // Anything else is what words it has.
    const said = [props.latex, props.name, props.caption, props.title, props.label, props.url].find((v) => typeof v === "string" && v.trim() !== "" && !(v === props.url && block.type === "image"));
    const text = texts(block.content);
    const kept = text.length > 0 ? text : words(typeof said === "string" ? said : "");
    return [...(kept.length > 0 ? [{ type: "paragraph" as const, props: {}, content: kept, children: [] }] : []), ...children];
  });
}

/** Blocks with nothing in their words that cannot be seen. */
function allSeen(blocks: readonly ProposedBlock[]): ProposedBlock[] {
  const each = (content: readonly ProposedText[]) => content.flatMap((t) => (seen(t.text) ? [{ ...t, text: seen(t.text) }] : []));
  return blocks.map((block) => {
    if (block.type === "divider") return block;
    if (block.type === "table") return { ...block, content: { ...block.content, rows: block.content.rows.map((row) => ({ cells: row.cells.map(each) })) } };
    return { ...block, content: each(block.content), children: allSeen(block.children) };
  });
}

/** Markdown the model wrote, as blocks. Throws MarkdownLimitError for what is too much. */
export function proposedFromMarkdown(markdown: string): ProposedBlock[] {
  if ((markdown.match(/\$/g)?.length ?? 0) > DOLLARS_MAX) throw new MarkdownLimitError("Too many equations.");
  const blocks: MarkdownBlock[] = [];
  for (const piece of pieces(markdown)) {
    // Read in pieces and within its limits: past them the parser takes minutes.
    try {
      parse(piece);
    } catch {
      throw new MarkdownLimitError("A part of it is too long or too nested. Use shorter blocks.");
    }
    blocks.push(...markdownToBlocks(piece));
  }
  assertSafeBlockTree(blocks);
  return allSeen(proposed(blocks));
}

/** Whether these blocks hold only what the closed set can, settings too: a replacement then loses nothing the member is not shown. */
export function onlyWords(blocks: readonly MarkdownBlock[]): boolean {
  const plain = (content: unknown): boolean =>
    content === undefined ||
    typeof content === "string" ||
    (Array.isArray(content) && content.every((raw) => {
      const item = record(raw);
      // Colours too: they would go without a word.
      return item.type === "text" && Object.entries(record(item.styles)).every(([style, on]) => !on || on === "default" || (STYLES as readonly string[]).includes(style));
    }));
  const unset = (props: unknown, shown: readonly string[] = [], own: Record<string, unknown> = UNSET): boolean =>
    Object.entries(record(props)).every(([key, value]) => value === undefined || value === null || shown.includes(key) || (key in own && value === own[key]));
  return blocks.every((block) => {
    if (!onlyWords(block.children ?? [])) return false;
    const { level, language } = block.props ?? {};
    if (!unset(block.props, ["level", "checked", "language", "emoji"], block.type === "callout" ? { ...UNSET, backgroundColor: "gray" } : UNSET) || (typeof level === "number" && level > 3) || (typeof language === "string" && DRAWN.test(language))) return false;
    if (block.type === "divider") return true;
    if (block.type === "table") {
      const { rows, columnWidths, headerCols } = record(block.content) as unknown as MarkdownTableContent;
      return Array.isArray(rows) && !headerCols && !columnWidths?.some((width) => typeof width === "number") && rows.every((row) => row.cells.every((cell) => (Array.isArray(cell) ? plain(cell) : unset(record(cell).props) && plain(record(cell).content))));
    }
    return TEXT_BLOCKS.has(block.type) && plain(block.content);
  });
}
