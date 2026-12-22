"use client";

// KT-3: the teamspaces a member sees, their people, and the changes to them.
// Changes are online only and shown once the server has said yes: they decide
// who reads what, so nothing is shown before it is true.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateTeamspaceRequest, PublicTeamspace, UpdateTeamspaceRequest } from "@saas/contracts/pages";
import type { ListTeamspaceMembersResponse, TeamspaceRole } from "@saas/contracts/membership";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { teamspaceErrorMessage } from "@/lib/teamspaces";

export function useTeamspaces(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<PublicTeamspace[], Error>({
    queryKey: qk.teamspaces(orgId),
    queryFn: async () => (await client.teamspaces.list(orgId)).teamspaces,
    enabled,
    staleTime: 60_000,
  });
}

/** Every teamspace, private and archived ones too; for workspace owners and admins. */
export function useAllTeamspaces(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<PublicTeamspace[], Error>({
    queryKey: qk.allTeamspaces(orgId),
    queryFn: async () => (await client.teamspaces.list(orgId, { all: true, archived: true })).teamspaces,
    enabled,
  });
}

/** KT-5: whether the member may make one: their role and the workspace's setting, as the server says. */
export function useMayMakeTeamspaces(orgId: string, enabled = true): boolean {
  const { client } = useSession();
  const asked = useQuery<boolean, Error>({
    queryKey: qk.mayMakeTeamspaces(orgId),
    queryFn: async () => (await client.teamspaces.list(orgId)).canCreate === true,
    enabled,
    staleTime: 60_000,
  });
  return asked.data === true;
}

export function useTeamspaceMembers(orgId: string, teamspaceId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<ListTeamspaceMembersResponse, Error>({
    queryKey: qk.teamspaceMembers(orgId, teamspaceId),
    queryFn: () => client.memberships.listTeamspaceMembers(orgId, teamspaceId),
    enabled,
  });
}

export function useTeamspaceActions(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();

  return React.useMemo(() => {
    /** Run a change; then ask again for everything about pages, since who reads what may have changed. */
    const run = async <T,>(change: () => Promise<T>, fail: string): Promise<T | null> => {
      try {
        return await change();
      } catch (err) {
        toast(teamspaceErrorMessage(err, fail));
        return null;
      } finally {
        // After a refusal too: what the app showed may be out of date.
        await qc.invalidateQueries({ queryKey: qk.pages(orgId) });
      }
    };
    return {
      create: (body: CreateTeamspaceRequest) =>
        run(async () => (await client.teamspaces.create(orgId, body, { idempotencyKey: crypto.randomUUID() })).teamspace, "Couldn't make the teamspace"),
      update: (id: string, body: UpdateTeamspaceRequest) =>
        run(async () => (await client.teamspaces.update(orgId, id, body)).teamspace, "Couldn't save that change"),
      archive: (id: string) => run(async () => (await client.teamspaces.archive(orgId, id)).teamspace, "Couldn't archive the teamspace"),
      unarchive: (id: string) => run(async () => (await client.teamspaces.unarchive(orgId, id)).teamspace, "Couldn't bring the teamspace back"),
      join: (id: string) => run(async () => (await client.teamspaces.join(orgId, id)).teamspace, "Couldn't join the teamspace"),
      setMember: (id: string, userId: string, role: TeamspaceRole) =>
        run(() => client.memberships.setTeamspaceMember(orgId, id, userId, { role }), "Couldn't change that person's access"),
      /** KT-4: a group's role in it, or the group out of it (null). */
      setGroup: (id: string, groupId: string, role: TeamspaceRole | null) =>
        run(
          async () => (role ? await client.groups.setInTeamspace(orgId, id, groupId, { role }) : await client.groups.removeFromTeamspace(orgId, id, groupId)),
          role ? "Couldn't change that group's access" : "Couldn't remove that group",
        ),
      /** Remove someone, or leave with your own id. */
      removeMember: (id: string, userId: string, leaving = false) =>
        run(async () => {
          const removed = await client.memberships.removeTeamspaceMember(orgId, id, userId);
          // Its section is not kept on this device after leaving.
          if (leaving) qc.removeQueries({ queryKey: qk.pageChildren(orgId, null, id), exact: true });
          return removed;
        }, leaving ? "Couldn't leave the teamspace" : "Couldn't remove that person"),
    };
  }, [client, orgId, qc, toast]);
}
