/**
 * Comments as the page shows them (keeper-collab KC-7, design §5): counts in
 * the block margin, threads in document order for the panel, and bodies with
 * their mentions. Pure TypeScript, tested without a DOM.
 */

import type { PublicCommentThread } from "@saas/contracts/pages";

/** Open threads per block id. */
export function openCountsByBlock(threads: readonly PublicCommentThread[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of threads) {
    if (t.resolvedAt) continue;
    counts.set(t.blockId, (counts.get(t.blockId) ?? 0) + 1);
  }
  return counts;
}

export interface OrderedThread {
  thread: PublicCommentThread;
  /** Its block is no longer in the page. */
  onDeletedBlock: boolean;
}

/** Threads in the order of their blocks in the page; those whose block is gone come last, oldest first. */
export function inDocumentOrder(threads: readonly PublicCommentThread[], blockOrder: readonly string[]): OrderedThread[] {
  const index = new Map(blockOrder.map((id, i) => [id, i]));
  const present = threads.filter((t) => index.has(t.blockId));
  const gone = threads.filter((t) => !index.has(t.blockId));
  present.sort((a, b) => index.get(a.blockId)! - index.get(b.blockId)!);
  return [
    ...present.map((thread) => ({ thread, onDeletedBlock: false })),
    ...gone.map((thread) => ({ thread, onDeletedBlock: true })),
  ];
}

export type BodyPart =
  | { kind: "text"; text: string }
  | { kind: "person"; userId: string; name: string }
  | { kind: "page"; pageId: string };

const MENTION_RE = /@\[(usr_[0-9a-f]{32}|pg_[0-9a-f]{32})\]/g;

/** A comment body split into text and mentions (`@[usr_…]`, `@[pg_…]`). */
export function bodyParts(body: string, people: ReadonlyMap<string, string>): BodyPart[] {
  const parts: BodyPart[] = [];
  let last = 0;
  for (const match of body.matchAll(MENTION_RE)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ kind: "text", text: body.slice(last, at) });
    const id = match[1]!;
    if (id.startsWith("usr_")) parts.push({ kind: "person", userId: id, name: people.get(id) ?? "someone" });
    else parts.push({ kind: "page", pageId: id });
    last = at + match[0].length;
  }
  if (last < body.length) parts.push({ kind: "text", text: body.slice(last) });
  return parts;
}

/** The DOM event that asks the editor to show a block's threads (the panel's choice). */
export const OPEN_THREAD_EVENT = "keeper:open-thread";
export interface OpenThreadDetail {
  blockId: string;
}
