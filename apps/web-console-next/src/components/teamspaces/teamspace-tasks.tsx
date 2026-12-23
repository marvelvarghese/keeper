"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { KnowledgeResponse } from "@saas/contracts/knowledge";
import { useFrame } from "@/components/app/frame-context";
import { Field } from "@/components/settings/field";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/** KE-4: whether action items of the teamspace's meetings go to a Tasks database of its own. For those who can edit there. */
export function TeamspaceTasks({ teamspaceId, onOpen }: { teamspaceId: string; onOpen: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const team = client.knowledge.ofTeamspace(teamspaceId);
  const key = qk.teamspaceKnowledge(orgId, teamspaceId);
  const q = useQuery<KnowledgeResponse>({ queryKey: key, queryFn: () => team.get(orgId), staleTime: 60_000, retry: 1 });
  const [busy, setBusy] = React.useState(false);
  const tasks = q.data?.roles.tasks;
  if (!q.data || !tasks || (!q.data.canSetUp && tasks.state !== "on")) return null;

  const run = async (change: () => Promise<KnowledgeResponse>) => {
    setBusy(true);
    try {
      qc.setQueryData(key, await change());
      void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
    } catch {
      toast("Couldn't save the change");
    } finally {
      setBusy(false);
    }
  };
  const on = tasks.state === "on";
  return (
    <Field label="Tasks from meetings">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="min-w-0 flex-1 basis-[200px] text-sm">
          {on && tasks.databaseId ? (
            <>
              Action items go to{" "}
              <Link href={pagePath(workspace.slug, tasks.databaseId)} onClick={onOpen} className="underline decoration-input underline-offset-[3px] hover:decoration-foreground">
                {tasks.title || "Untitled"}
              </Link>
            </>
          ) : (
            <span className="text-muted-foreground">Action items go to each person&apos;s own Tasks</span>
          )}
        </p>
        {q.data.canSetUp ? (
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void run(() => (on ? team.stop(orgId, "tasks") : team.setUp(orgId)))}>
            {on ? "Turn off" : tasks.databaseId ? "Use the teamspace's" : "Make one here"}
          </Button>
        ) : null}
      </div>
    </Field>
  );
}
