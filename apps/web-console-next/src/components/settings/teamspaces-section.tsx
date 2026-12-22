"use client";

import * as React from "react";
import { NewTeamspaceForm } from "@/components/teamspaces/new-teamspace-form";
import { TeamspaceIcon } from "@/components/teamspaces/teamspace-icon";
import { TeamspaceSettingsDialog } from "@/components/teamspaces/teamspace-settings";
import { useAllTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { accessLabel, settingsTeamspaces } from "@/lib/teamspaces";

/**
 * KT-3: every teamspace of the workspace, for its owners and admins: private
 * and archived ones too. They manage each one's settings and people; its
 * pages stay closed to them until they are one of its people.
 */
export function TeamspacesSection() {
  const { workspace } = useFrame();
  const teamspaces = useAllTeamspaces(workspace.id);
  const [making, setMaking] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const list = settingsTeamspaces(teamspaces.data);

  return (
    <div>
      <p className="text-sm text-muted-foreground">
        You manage every teamspace here, private ones too. To read a closed or private one&apos;s pages, add yourself to it.
      </p>
      <div className="mt-4">
        {making ? (
          <NewTeamspaceForm onDone={() => setMaking(false)} />
        ) : (
          <Button variant="secondary" onClick={() => setMaking(true)}>
            New teamspace
          </Button>
        )}
      </div>
      {teamspaces.isLoading ? (
        <div aria-busy className="mt-5 space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : teamspaces.data === undefined ? (
        <div className="mt-5">
          <p className="text-muted-foreground">Couldn&apos;t load teamspaces.</p>
          <Button variant="secondary" className="mt-3" onClick={() => void teamspaces.refetch()}>
            Try again
          </Button>
        </div>
      ) : list.length === 0 ? (
        <p className="mt-5 text-faint">No teamspaces yet.</p>
      ) : (
        <ul className="mt-5">
          {list.map((t) => (
            <li key={t.id} className="flex min-h-11 items-center gap-3">
              <TeamspaceIcon icon={t.icon} />
              <span className="min-w-0 flex-1 truncate" title={t.name}>
                {t.name}
              </span>
              <span className="shrink-0 text-muted-foreground">{t.archivedAt ? "Archived" : accessLabel(t.access)}</span>
              <Button variant="quiet" size="sm" aria-label={`Manage ${t.name}`} onClick={() => setOpenId(t.id)}>
                Manage
              </Button>
            </li>
          ))}
        </ul>
      )}
      <TeamspaceSettingsDialog teamspace={list.find((t) => t.id === openId) ?? null} onClose={() => setOpenId(null)} />
    </div>
  );
}
