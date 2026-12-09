"use client";

import { wrap } from "@/lib/api";
import { useApiQuery, qk, type AsyncState } from "@/lib/query";
import { useSession } from "@/lib/session";
import type { PublicMember } from "@saas/contracts/membership";

/**
 * A workspace's members: one shared, cached query.
 *
 * The API answers owners and admins only (`organization.member.list` in the
 * policy engine) and tells everyone else the workspace is not found. Nothing
 * else at the edge says what the signed-in person's role is, so this is also
 * how the app learns it: a list that loads means they may manage members,
 * which is what `canManage` reports. It is false while loading, so a control
 * that depends on it appears rather than disappears.
 */
export function useMembers(orgId: string): AsyncState<PublicMember[]> & { canManage: boolean } {
  const { client } = useSession();
  const members = useApiQuery(qk.members(orgId), () =>
    wrap(async () => (await client.memberships.listMembers(orgId)).members),
  );
  return { ...members, canManage: members.data !== null };
}
