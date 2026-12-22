// KS-3: a search snippet as text runs. The server marks matches with
// private-use characters (U+E000 … U+E001), never HTML, so the snippet is
// shown as plain text with the marked runs highlighted.

import { SEARCH_MARK_END, SEARCH_MARK_START } from "@saas/contracts/pages";

export interface SnippetRun {
  text: string;
  match: boolean;
}

/** The snippet in runs, matched or not; a stray marker is dropped, never shown. */
export function snippetRuns(snippet: string): SnippetRun[] {
  const runs: SnippetRun[] = [];
  let match = false;
  let text = "";
  const flush = () => {
    if (text) runs.push({ text, match });
    text = "";
  };
  for (const ch of snippet.replace(/\s+/g, " ")) {
    if (ch === SEARCH_MARK_START) {
      flush();
      match = true;
    } else if (ch === SEARCH_MARK_END) {
      flush();
      match = false;
    } else if (ch >= "\uE000" && ch <= "\uF8FF") {
      // Any other private-use character: not ours to show.
    } else {
      text += ch;
    }
  }
  flush();
  return runs;
}

/** Where a result opens: at its block when the server named one. */
export function resultHref(pageHref: string, blockId: string | null): string {
  return blockId ? `${pageHref}#block-${encodeURIComponent(blockId)}` : pageHref;
}
