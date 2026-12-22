"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { workspaceHomePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { WorkspaceSquare } from "./workspace-square";

/** KT-6: "Join Acme" in the switcher, for each workspace the person's email domain lets them into. */
export function JoinableWorkspaces({ go }: { go: (path: string) => void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  // Offered when it can be read, and nothing said when it cannot.
  const joinable = useQuery({
    queryKey: qk.joinableWorkspaces(),
    queryFn: async () => (await client.auth.joinableWorkspaces()).workspaces,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const join = async (id: string, name: string) => {
    try {
      const { workspace } = await client.auth.joinWorkspace(id);
      // The frame opens only a workspace it has in its list.
      await qc.invalidateQueries({ queryKey: qk.workspaces() });
      void qc.invalidateQueries({ queryKey: qk.joinableWorkspaces() });
      go(workspaceHomePath(workspace.slug));
    } catch (err) {
      // A plan's member limit: the API's sentence is the reason.
      const e = err as { code?: string; message?: string };
      toast(e.code === "precondition_failed" && e.message ? e.message : `Couldn't join ${name}`);
    }
  };
  return (
    <>
      {(joinable.data ?? []).map((w) => (
        <DropdownMenuItem key={w.id} onSelect={() => void join(w.id, w.name)}>
          <WorkspaceSquare name={w.name} />
          <span className="min-w-0 flex-1 truncate">Join {w.name}</span>
        </DropdownMenuItem>
      ))}
    </>
  );
}
