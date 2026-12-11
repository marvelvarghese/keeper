/**
 * Returns the trimmed URL if `text` is a single bare `http://` or `https://`
 * URL (no internal whitespace), or `null` otherwise.
 */
export function parseBareHttpUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** True when a BlockNote paragraph block has no text/inline content. */
export function isEmptyParagraphBlock(block: { type?: string; content?: unknown } | null | undefined): boolean {
  if (!block || block.type !== "paragraph") return false;
  if (!Array.isArray(block.content)) return true;
  if (block.content.length === 0) return true;
  return block.content.every(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      "text" in item &&
      typeof (item as { text?: unknown }).text === "string" &&
      ((item as { text: string }).text.trim() === ""),
  );
}
