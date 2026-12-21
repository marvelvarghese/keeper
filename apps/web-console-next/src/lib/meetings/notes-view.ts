// KP-16: the meeting page's Enhanced / My notes switch.
//
// Enhance writes its notes after the member's own, as top-level blocks it
// records by id (PublicEnhanceRun.blockIds, heading first). The page stays
// one document; the switch only decides which part of it is drawn:
//
//   Enhanced  — the last run's section: every top-level block from the first
//               of its blocks still on the page onwards, so a line the member
//               adds inside the section stays in view.
//   My notes  — every top-level block the run did not write.
//
// Pure and DOM-free, so it is unit-tested; the component turns the result
// into one scoped <style>.

import type { PublicEnhanceRun } from "@saas/contracts/meetings";

export type NotesView = "enhanced" | "mine";

/** The newest run that wrote blocks, or null (no switch without one). */
export function lastEnhancedRun(runs: readonly PublicEnhanceRun[] | undefined): PublicEnhanceRun | null {
  for (const run of runs ?? []) {
    if (run.state === "succeeded" && run.blockIds.length > 0) return run;
  }
  return null;
}

/** The first of the run's blocks that is still on the page, or null. */
export function firstPresentBlock(blockIds: readonly string[], present: (id: string) => boolean): string | null {
  for (const id of blockIds) if (present(id)) return id;
  return null;
}

export function parseNotesView(raw: string | null): NotesView {
  return raw === "mine" ? "mine" : "enhanced";
}

const attr = (id: string): string => `[data-id="${id.replace(/["\\]/g, "\\$&")}"]`;

/**
 * The rule that hides the other part of the page, scoped to `scope` (a
 * selector for the element around the editor). Only top-level blocks are
 * matched: a nested block goes with its parent.
 */
export function notesViewCss(scope: string, view: NotesView, blockIds: readonly string[], firstPresent: string): string {
  const top = `${scope} .bn-editor > .bn-block-group > .bn-block-outer`;
  if (view === "enhanced") return `${top}:has(~ .bn-block-outer${attr(firstPresent)}){display:none}`;
  if (blockIds.length === 0) return "";
  return `${blockIds.map((id) => `${top}${attr(id)}`).join(",")}{display:none}`;
}
