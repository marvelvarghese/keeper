/** KX-5: what a recurring meeting's page says about where its series is filed. */

import type { SeriesResponse } from "@saas/contracts/meetings";

export type SeriesLine =
  | { kind: "offer"; placeId: string; text: string; more: string | null; others: boolean }
  /** Others can read in the place they chose, and could not when they chose it: this one stayed out until they say. */
  | { kind: "shared"; text: string; more: string }
  /** The place they chose is gone, or no longer theirs to edit: this one stayed where it was made. */
  | { kind: "gone"; text: string; more: null };

const readers = (place: string) => `Everyone who can open “${place}” can read them.`;

/** The line to show, or null when there is nothing to say. */
export function seriesLine(series: SeriesResponse["series"]): SeriesLine | null {
  if (!series) return null;
  const { here, place: kept, state, title } = series;
  const name = title.trim() || "this meeting";
  // Put somewhere by hand: a new place to offer, also where the old one is gone.
  if (here && state !== "here") {
    const place = here.title.trim() || "Untitled";
    return {
      kind: "offer",
      placeId: here.pageId ?? here.teamspaceId ?? "",
      text: `File every “${name}” in “${place}”?`,
      more: here.others ? readers(place) : null,
      others: here.others,
    };
  }
  if (state === "shared" && kept) {
    const place = kept.title.trim() || "Untitled";
    return { kind: "shared", text: `Other people can read in “${place}” now, so this “${name}” stayed here. File every one there anyway?`, more: readers(place) };
  }
  if (state === "gone") return { kind: "gone", text: `The place “${name}” is filed in is gone, or you can't edit it any more. This one stayed here.`, more: null };
  return null;
}
