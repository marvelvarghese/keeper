// KG-34: what is said when the notes of a meeting are ready. Plain functions,
// for the tests.

import type { PublicInboxItem } from "@saas/contracts/pages";

export interface NotesReady {
  /** To say now: they came while the app was open, and another page is being read. */
  say: PublicInboxItem[];
  /** The page with the notes is open: seen, without a word. */
  seen: PublicInboxItem[];
}

/**
 * The unread notes among `items`. `known`: the ids there were at the last
 * look, null at the first, when what waits is the badge's to say.
 */
export function notesReady(known: ReadonlySet<string> | null, items: readonly PublicInboxItem[], openPageId: string | null): NotesReady {
  const unread = items.filter((i) => i.kind === "notes" && !i.readAt);
  return {
    say: known ? unread.filter((i) => !known.has(i.id) && i.pageId !== openPageId) : [],
    seen: unread.filter((i) => i.pageId === openPageId),
  };
}
