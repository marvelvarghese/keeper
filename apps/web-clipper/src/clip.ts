// What Keeper takes in one page.

/** pages-worker takes 200 blocks, 4,000 lines and 256 KiB; these leave it some room. */
export const LIMITS = { blocks: 180, lines: 3_800, bytes: 240_000 };
const ITEM_RE = /^\s*(?:[-*+]|\d+\.)\s/;

interface Piece {
  text: string;
  before: string;
  blocks: number;
}

/** The Markdown in pieces it may be cut between: blocks, and the items of a list. */
function pieces(markdown: string): Piece[] {
  const out: Piece[] = [];
  let fence: string | null = null;
  let blank = true;
  for (const line of markdown.split("\n")) {
    const last = out[out.length - 1];
    if (fence !== null) {
      last!.text += `\n${line}`;
      if (line.trim().startsWith(fence) && /^[`~]+$/.test(line.trim())) fence = null;
      blank = false;
      continue;
    }
    if (line.trim() === "") {
      blank = true;
      continue;
    }
    const item = ITEM_RE.test(line);
    if (blank || item || !last) out.push({ text: line, before: blank ? "\n\n" : "\n", blocks: 1 });
    else last.text += `\n${line}`;
    // A paragraph with pictures in it becomes a block for each, and one for the words between.
    out[out.length - 1]!.blocks += 2 * (line.match(/!\[/g)?.length ?? 0);
    fence = /^\s*(?:(?:[-*+]|\d+\.)\s+)?(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
    blank = false;
  }
  return out;
}

const CUT = "*This is only the start of the page. The rest is at the link above.*";

/** A clip: the page's address as a bookmark, then as much of `body` as fits. `share` under 1 takes less. */
export function clipMarkdown(url: string, body: string, share = 1): { markdown: string; cut: boolean } {
  const bookmark = `<${url.replace(/[<>\s]/g, encodeURIComponent)}>`;
  let text = "";
  let blocks = 2;
  let lines = 6;
  let bytes = bookmark.length * 3 + 200;
  let cut = false;
  for (const piece of pieces(body)) {
    blocks += piece.blocks;
    lines += piece.text.split("\n").length + 1;
    bytes += new TextEncoder().encode(piece.text).length + 2;
    if (blocks > LIMITS.blocks * share || lines > LIMITS.lines * share || bytes > LIMITS.bytes * share) {
      cut = true;
      break;
    }
    text += (text ? piece.before : "") + piece.text;
  }
  return { markdown: [bookmark, text, cut ? CUT : ""].filter(Boolean).join("\n\n"), cut };
}
