"use client";

import { wrap } from "@/lib/api";
import { useApiQuery, qk, type AsyncState } from "@/lib/query";
import { useSession } from "@/lib/session";
import type { PublicMember } from "@saas/contracts/membership";

/**
 * A workspace's members: one shared, cached query.
 *
 * Every member of a workspace may list its members, each with a name and an
 * email. The list is read whole: the API pages it (100 at a time) and this
 * follows the cursor to the end, so a large workspace is not cut at a page.
 *
 * What the signed-in person may DO here is not read off this list: their role
 * comes with the workspace itself (`workspace.role`, src/lib/roles.ts).
 */
export function useMembers(orgId: string, enabled = true): AsyncState<PublicMember[]> {
  const { client } = useSession();
  return useApiQuery(qk.members(orgId), () => wrap(() => client.memberships.listAllMembers(orgId)), {
    enabled,
  });
}
