/**
 * The screens a phone has gone through since a place or the side menu was
 * chosen (keeper-phones KZ-20). The first has the menu's button, the ones
 * opened from it a way back. Pure.
 */

/** How the address came to change: from the menu or a place, by the browser's own back or forward, or by a link. */
export type Way = "root" | "history" | "link";

export function stackAfter(stack: readonly string[], path: string, way: Way): readonly string[] {
  if (stack[stack.length - 1] === path) return way === "root" && stack.length > 1 ? [path] : stack;
  if (way === "root") return [path];
  if (way === "history") return stack[stack.length - 2] === path ? stack.slice(0, -1) : [path];
  return [...stack, path];
}
