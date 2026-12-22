// KD-6: the position key for a view moved in the bar. Apart from
// database-filters.ts because fractional-indexing ships as ES modules only.

import { generateKeyBetween } from "fractional-indexing";
import type { PublicView } from "@saas/contracts/databases";
import { viewNeighbours } from "./database-filters";

export function viewPositionAt(views: readonly PublicView[], from: number, to: number): string | null {
  const at = viewNeighbours(views, from, to);
  if (!at) return null;
  try {
    return generateKeyBetween(at.before, at.after);
  } catch {
    return null;
  }
}
