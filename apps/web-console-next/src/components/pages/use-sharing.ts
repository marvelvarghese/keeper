"use client";

// KS-8: the sharing reads the app makes, each one cached query.

import { useQuery } from "@tanstack/react-query";
import type { GetPageAccessResponse, PublicPage, SharedWithMeResponse } from "@saas/contracts/pages";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

/** Who has access to a page and why; the caller's level and whether they may share. */
export function usePageAccess(orgId: string, pageId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<GetPageAccessResponse>({
    queryKey: qk.pageAccess(orgId, pageId),
    queryFn: () => client.pages.access(orgId, pageId),
    enabled,
  });
}

/** The sidebar's Shared: pages granted to the member whose parent they cannot open. */
export function useSharedPages(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<PublicPage[]>({
    queryKey: qk.sharedPages(orgId),
    queryFn: async () => (await client.sharing.shared(orgId)).pages,
    enabled,
    staleTime: 60_000,
  });
}

/** What was shared with the signed-in person's email, per workspace. */
export function useSharedWithMe(enabled = true) {
  const { client } = useSession();
  return useQuery<SharedWithMeResponse["workspaces"]>({
    queryKey: qk.sharedWithMe(),
    queryFn: async () => (await client.sharing.sharedWithMe()).workspaces,
    enabled,
    staleTime: 60_000,
  });
}
