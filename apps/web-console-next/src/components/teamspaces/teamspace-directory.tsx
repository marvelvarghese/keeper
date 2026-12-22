"use client";

import * as React from "react";
import type { PublicTeamspace } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { accessLabel, canMakeTeamspaces, directoryAction, directoryTeamspaces } from "@/lib/teamspaces";
import { NewTeamspaceForm } from "./new-teamspace-form";
import { TeamspaceIcon } from "./teamspace-icon";
import { useMayMakeTeamspaces, useTeamspaceActions, useTeamspaces } from "./use-teamspaces";

/**
 * KT-3: the workspace's teamspaces: the open and closed ones, and the
 * member's own. An open one can be joined here; for a closed one the person
 * asks one of its owners. Members, admins and owners make new ones here.
 */
export function TeamspaceDirectory({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { workspace } = useFrame();
  const teamspaces = useTeamspaces(workspace.id, open);
  const mayJoin = canMakeTeamspaces(workspace.role);
  const mayMake = useMayMakeTeamspaces(workspace.id, open && mayJoin);
  const [making, setMaking] = React.useState(false);
  const list = directoryTeamspaces(teamspaces.data);
  React.useEffect(() => {
    if (!open) setMaking(false);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[480px] grid-cols-[minmax(0,1fr)]">
        <div className="space-y-1 pr-8">
          <DialogTitle>Teamspaces</DialogTitle>
          <DialogDescription>Parts of the workspace with their own pages and people.</DialogDescription>
        </div>
        {teamspaces.isLoading ? (
          <div aria-busy className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : teamspaces.data === undefined ? (
          <div>
            <p className="text-sm text-muted-foreground">Couldn&apos;t load teamspaces.</p>
            <Button variant="secondary" className="mt-3" onClick={() => void teamspaces.refetch()}>
              Try again
            </Button>
          </div>
        ) : list.length === 0 ? (
          <p className="text-sm text-faint">No teamspaces yet.</p>
        ) : (
          <ul className="-mx-2">
            {list.map((t) => (
              <DirectoryRow key={t.id} teamspace={t} canJoin={mayJoin} />
            ))}
          </ul>
        )}
        {mayMake ? (
          making ? (
            <NewTeamspaceForm onDone={() => setMaking(false)} />
          ) : (
            <Button variant="secondary" className="justify-self-start" onClick={() => setMaking(true)}>
              New teamspace
            </Button>
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DirectoryRow({ teamspace, canJoin }: { teamspace: PublicTeamspace; canJoin: boolean }) {
  const { workspace } = useFrame();
  const actions = useTeamspaceActions(workspace.id);
  const [busy, setBusy] = React.useState(false);
  const offer = directoryAction(teamspace, canJoin);
  return (
    <li className="flex min-h-11 items-center gap-2.5 rounded-md px-2">
      <TeamspaceIcon icon={teamspace.icon} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium" title={teamspace.name}>
        {teamspace.name}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">{accessLabel(teamspace.access)}</span>
      <span className="flex w-24 shrink-0 justify-end">
        {offer === "join" ? (
          <Button
            variant="secondary"
            size="sm"
            loading={busy}
            aria-label={`Join ${teamspace.name}`}
            onClick={async () => {
              setBusy(true);
              await actions.join(teamspace.id);
              setBusy(false);
            }}
          >
            Join
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">{offer === "joined" ? "Joined" : "Ask an owner"}</span>
        )}
      </span>
    </li>
  );
}
