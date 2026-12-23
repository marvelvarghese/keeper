"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { GetPageAccessResponse, PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { usePageActions } from "@/components/pages/use-pages";
import { useTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { useToast } from "@/components/ui/toast";
import { audienceOf, isMeetingPage, isUnfiled, landsUnfiled, moveBack, nowReadableBy } from "@/lib/meetings/filing";
import { cachedChildren, findCached, seedPageRecords } from "@/lib/page-cache";
import { pageTitle, type MoveIntent } from "@/lib/page-tree";
import { useSession } from "@/lib/session";

/** How long a move's toast waits to be able to say who can read the page now. */
const ACCESS_WAIT_MS = 2000;

/**
 * KG-33: moves that say where the page went, with Undo, and who can read it
 * now when more people can. The page moves at once; only the words wait.
 */
export function useFiling() {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { move } = usePageActions(orgId, workspace.slug);
  const teamspaces = useTeamspaces(orgId).data;

  return React.useMemo(() => {
    /** Move it, then say so. `where`: "Meetings", a page's title or a teamspace's name; `under`: the page, when the caller has it. */
    const place = async (page: PublicPage, intent: MoveIntent, where: string, under?: PublicPage): Promise<void> => {
      // A page found by search need not be in the tree.
      if (under) seedPageRecords(qc, orgId, [under]);
      const back = moveBack(page, cachedChildren(qc, orgId, page.parentId, page.teamspaceId ?? null) ?? []);
      const target = intent.parentId ? findCached(qc, orgId, intent.parentId) : undefined;
      const section = intent.parentId ? (target?.teamspaceId ?? null) : intent.teamspaceId !== undefined ? intent.teamspaceId : (page.teamspaceId ?? null);

      // Of the two places, not of the page: they are the same before and after.
      const accessOf = (id: string | null) => (id ? client.pages.access(orgId, id) : Promise.resolve(null));
      const asked = Promise.all([accessOf(page.parentId), accessOf(intent.parentId), client.pages.access(orgId, page.id)]).catch(() => undefined);
      const moved = move(intent, page);
      const late = new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), ACCESS_WAIT_MS));
      const [answers, ok] = await Promise.all([Promise.race([asked, late]), moved]);
      if (!ok) return;

      toast(`Moved to ${where}.${reads(answers)}`, { long: true, action: { label: "Undo", onSelect: () => void move(back, { ...page, parentId: intent.parentId, teamspaceId: section }) } });

      function reads(a: [GetPageAccessResponse | null, GetPageAccessResponse | null, GetPageAccessResponse] | undefined): string {
        // Restricted itself, it takes that along: nobody new reads it.
        if (a?.[2].restricted?.inherited === false) return "";
        // Not known: a page may be shared with more or fewer than it seems.
        if (!a && (intent.parentId || page.parentId)) return " Who can read it follows its new place.";
        const now = nowReadableBy(audienceOf(page.teamspaceId ?? null, a?.[0] ?? null), audienceOf(section, a?.[1] ?? null), teamspaces ?? [], workspace.name);
        return now ? ` ${now}` : "";
      }
    };

    /** Out of the page or teamspace it is in, to Meetings. */
    const toMeetings = (page: PublicPage): Promise<void> => place(page, { id: page.id, parentId: null, teamspaceId: null }, "Meetings");

    return {
      place,
      toMeetings,
      isMeeting: (page: PublicPage) => isMeetingPage(qc, orgId, page),
      /** Something dropped on the tree: an ordinary page moves as it always has. */
      drop: (page: PublicPage, intent: MoveIntent, where: string): void => {
        if (!isMeetingPage(qc, orgId, page)) void move(intent, page);
        else if (!landsUnfiled(page, intent)) void place(page, intent, where);
        // The top of Pages holds no meetings: it goes to Meetings, or is there.
        else if (!isUnfiled(page)) void toMeetings(page);
        else toast("Meetings are kept under Meetings. Drop this one on a page to file it there.", { long: true });
      },
      /** A page's name for the toast. */
      nameOf: (id: string) => pageTitle(findCached(qc, orgId, id)),
    };
  }, [client, qc, orgId, toast, move, teamspaces, workspace.name]);
}
