// Fast or Deep (keeper-chat KH-7), without React.

import type { ChatDepth } from "@saas/contracts/chat";

export const DEPTHS: ReadonlyArray<{ value: ChatDepth; label: string; hint: string }> = [
  { value: "fast", label: "Fast", hint: "For most questions" },
  { value: "deep", label: "Deep", hint: "Thinks longer and uses more AI" },
];

const KEY = "keeper.chat.depth";

/** What this device last chose. */
export function readDepth(storage: Pick<Storage, "getItem"> | null): ChatDepth {
  try {
    return storage?.getItem(KEY) === "deep" ? "deep" : "fast";
  } catch {
    return "fast";
  }
}

export function writeDepth(storage: Pick<Storage, "setItem"> | null, depth: ChatDepth): void {
  try {
    storage?.setItem(KEY, depth);
  } catch {
    // Not remembered: it is only a preference.
  }
}
