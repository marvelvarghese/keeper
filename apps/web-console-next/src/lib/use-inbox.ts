"use client";

import { useQuery } from "@tanstack/react-query";
import type { ListInboxResponse } from "@saas/contracts/pages";
import { useSession } from "@/lib/session";

export const inboxKey = (orgId: string, filter: string) => ["inbox", orgId, filter] as const;

/** The member's inbox (KC-9): refreshed every 60 s and on window focus. */
export function useInbox(orgId: string, filter: "unread" | "all" | "archived" = "unread", enabled = true) {
  const { client } = useSession();
  return useQuery<ListInboxResponse>({
    queryKey: inboxKey(orgId, filter),
    queryFn: () => client.pages.listInbox(orgId, { filter }),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    enabled,
  });
}

/** The fragment that opens a page at a block (and its thread, for a comment); none for an item about the whole page. */
export function blockHash(blockId: string, thread: boolean): string {
  if (!blockId) return "";
  return `#${thread ? "thread" : "block"}-${encodeURIComponent(blockId)}`;
}

/** The block a `#block-…` or `#thread-…` fragment names, and whether to open its thread. */
export function parseBlockHash(hash: string): { blockId: string; thread: boolean } | null {
  const m = /^#(block|thread)-(.+)$/.exec(hash);
  if (!m) return null;
  try {
    return { blockId: decodeURIComponent(m[2]!), thread: m[1] === "thread" };
  } catch {
    return null;
  }
}
