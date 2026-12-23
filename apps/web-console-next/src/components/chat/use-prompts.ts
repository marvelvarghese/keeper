"use client";

import { useQuery } from "@tanstack/react-query";
import type { ListChatPromptsResponse } from "@saas/contracts/chat";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

/** KH-5: the prompts the member can run in the chat. */
export function useChatPrompts(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<ListChatPromptsResponse>({ queryKey: qk.chatPrompts(orgId), queryFn: () => client.chats.prompts.list(orgId), staleTime: 5 * 60_000, enabled });
}
