/** What a member typed as one line of text: single spaces, and no controls, invisible or direction marks, but for the two joiners that Persian, Hindi and emoji are written with. */
export function cleanLine(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[^\P{Cf}\u200c\u200d]/gu, "").replace(/\s+/g, " ").trim();
}
