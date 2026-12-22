"use client";

import * as React from "react";
import { FileText } from "lucide-react";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { usePageActions } from "@/components/pages/use-pages";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { pageTitle } from "@/lib/page-tree";
import { moveTargets, type MoveTarget } from "@/lib/teamspaces";
import { TeamspaceIcon } from "./teamspace-icon";
import { useTeamspaces } from "./use-teamspaces";

/** KT-3: where "Move to" can put the page; empty when there is nowhere else, and the menu leaves it out. */
export function useMoveTargets(page: PublicPage, enabled = true): MoveTarget[] {
  const { workspace } = useFrame();
  const teamspaces = useTeamspaces(workspace.id, enabled);
  return React.useMemo(() => (enabled ? moveTargets(page, teamspaces.data) : []), [enabled, page, teamspaces.data]);
}

/** The sections a page can go to the top of. A dialog, not a submenu: the same on a phone. */
export function MoveToDialog({ page, open, onOpenChange }: { page: PublicPage; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { workspace } = useFrame();
  const actions = usePageActions(workspace.id, workspace.slug);
  const targets = useMoveTargets(page, open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[360px] grid-cols-[minmax(0,1fr)]">
        <div className="space-y-1 pr-8">
          <DialogTitle className="truncate">Move “{pageTitle(page)}” to</DialogTitle>
          <DialogDescription>The pages inside it go too. Who can read them follows the new place.</DialogDescription>
        </div>
        <ul className="-mx-2">
          {targets.map((t) => (
            <li key={t.teamspaceId ?? "workspace"}>
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  void actions.move({ id: page.id, parentId: null, teamspaceId: t.teamspaceId });
                }}
                className="flex h-9 w-full items-center gap-2.5 rounded-sm px-2 text-left text-sm hover:bg-hover touch:h-11 touch:text-[15px]"
              >
                {t.teamspaceId ? <TeamspaceIcon icon={t.icon} /> : <FileText className="h-4 w-[18px] shrink-0 text-faint" aria-hidden />}
                <span className="truncate">{t.label}</span>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
