"use client";

// KT-4: the workspace's groups, who is in one, and the changes to them.
// Online only and shown once the server has said yes, as with teamspaces.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateGroupRequest, GetGroupResponse, PublicGroup, UpdateGroupRequest } from "@saas/contracts/membership";
import { useToast } from "@/components/ui/toast";
import { groupErrorMessage } from "@/lib/groups";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

export function useGroups(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<PublicGroup[], Error>({
    queryKey: qk.groups(orgId),
    queryFn: async () => (await client.groups.list(orgId)).groups,
    enabled,
    staleTime: 60_000,
  });
}

export function useGroup(orgId: string, groupId: string) {
  const { client } = useSession();
  return useQuery<GetGroupResponse, Error>({ queryKey: qk.group(orgId, groupId), queryFn: () => client.groups.get(orgId, groupId) });
}

export function useGroupActions(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  return React.useMemo(() => {
    /** Run a change, then ask again for the groups and for who reads what. */
    const run = async <T,>(change: () => Promise<T>, fail: string): Promise<T | null> => {
      try {
        return await change();
      } catch (err) {
        toast(groupErrorMessage(err, fail));
        return null;
      } finally {
        await Promise.all([qk.groups(orgId), qk.pages(orgId)].map((queryKey) => qc.invalidateQueries({ queryKey })));
      }
    };
    return {
      create: (body: CreateGroupRequest) =>
        run(async () => (await client.groups.create(orgId, body, { idempotencyKey: crypto.randomUUID() })).group, "Couldn't make the group"),
      update: (id: string, body: UpdateGroupRequest) => run(async () => (await client.groups.update(orgId, id, body)).group, "Couldn't save that change"),
      remove: (id: string) => run(() => client.groups.delete(orgId, id), "Couldn't delete the group"),
      addMember: (id: string, userId: string) => run(() => client.groups.addMember(orgId, id, userId), "Couldn't add that person"),
      removeMember: (id: string, userId: string) => run(() => client.groups.removeMember(orgId, id, userId), "Couldn't remove that person"),
    };
  }, [client, orgId, qc, toast]);
}
