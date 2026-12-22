"use client";

import { useQuery } from "@tanstack/react-query";
import type { PublicApiKey } from "@saas/contracts/api-keys";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

/** Pages of keys read at most: 1,000 keys, revoked ones included. */
const MAX_PAGES = 10;

/** KU-2: the workspace's API keys that are not revoked, newest first. Owners and admins only: the API answers 404 to others. */
export function useApiKeys(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<PublicApiKey[]>({
    queryKey: qk.apiKeys(orgId),
    enabled,
    queryFn: async () => {
      const keys: PublicApiKey[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < MAX_PAGES; i++) {
        const page: { apiKeys: PublicApiKey[]; nextCursor: string | null } = await client.apiKeys.listPage(orgId, {
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        keys.push(...page.apiKeys.filter((k) => k.revokedAt === null));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      return keys;
    },
  });
}
