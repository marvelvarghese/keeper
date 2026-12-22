"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateCommentRequest, ListCommentsResponse } from "@saas/contracts/pages";
import { useSession } from "@/lib/session";

/** The page's threads: refreshed every 30 s and on focus, and after every change made here (KC-7). */
export function useComments(orgId: string, pageId: string, state: "open" | "all" = "all") {
  const { client } = useSession();
  return useQuery<ListCommentsResponse>({
    queryKey: ["comments", orgId, pageId, state],
    queryFn: () => client.pages.listComments(orgId, pageId, state),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    staleTime: 5_000,
  });
}

export function useCommentActions(orgId: string, pageId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["comments", orgId, pageId] });
  const add = useMutation({
    mutationFn: (body: CreateCommentRequest) => client.pages.addComment(orgId, pageId, body),
    onSuccess: refresh,
  });
  const resolve = useMutation({
    mutationFn: ({ threadId, resolved }: { threadId: string; resolved: boolean }) =>
      client.pages.resolveComment(orgId, pageId, threadId, resolved),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (commentId: string) => client.pages.deleteComment(orgId, pageId, commentId),
    onSuccess: refresh,
  });
  return { add, resolve, remove };
}
