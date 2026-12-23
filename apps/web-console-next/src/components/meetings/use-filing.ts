"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { usePageActions } from "@/components/pages/use-pages";
import { useTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { useToast } from "@/components/ui/toast";
import { isMeetingPage, isUnfiled, landsUnfiled, moveBack, moveOutcome } from "@/lib/meetings/filing";
import { outboxFor } from "@/lib/outbox-runtime";
import { cachedChildren, findCached, seedPageRecords } from "@/lib/page-cache";
import { pageTitle, type MoveIntent } from "@/lib/page-tree";
import { useSession } from "@/lib/session";

/** How long the words after a move wait for the server to say who can read it. */
const WAIT_MS = 2000;

/** From now on: the answer to each, or undefined when it failed or did not come in time. */
function waiting(): <T>(asked: Promise<T>) => Promise<T | undefined> {
  const late = new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), WAIT_MS));
  return (asked) => Promise.race([asked.catch(() => undefined), late]);
}

/**
 * KG-33: moves that say where the page went, with Undo, and who can read it
 * now when more people can. The move is stored and sent at once, so whatever
 * is done next comes after it; only the words wait.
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
    /**
     * Move it, then say so. `where`: "Meetings", a page's title or a
     * teamspace's name; `under`: the page, when the caller has it. `quiet`:
     * only when more people can read it, or may.
     */
    const place = async (row: PublicPage, intent: MoveIntent, where: string, { under, quiet = false }: { under?: PublicPage; quiet?: boolean } = {}): Promise<void> => {
      // A page found by search need not be in the tree.
      if (under) seedPageRecords(qc, orgId, [under]);
      const target = intent.parentId ? findCached(qc, orgId, intent.parentId) : undefined;
      const to = {
        parentId: intent.parentId,
        teamspaceId: intent.parentId ? (target?.teamspaceId ?? null) : intent.teamspaceId !== undefined ? intent.teamspaceId : (row.teamspaceId ?? null),
      };
      // A meeting's row says "at the top" also for one under a page the member
      // cannot open. Not so for one this device made or moved a moment ago.
      const pending = (outboxFor(orgId)?.waiting ?? []).some(({ op }) => (op.kind === "page.create" || op.kind === "page.move") && op.id === row.id);
      const atTop = isUnfiled(row) && isMeetingPage(qc, orgId, row);
      const siblings = (parentId: string | null, teamspaceId: string | null) => cachedChildren(qc, orgId, parentId, teamspaceId) ?? [];
      const level = [...siblings(row.parentId, row.teamspaceId ?? null)];

      // Asked as the move is sent; the page's own answer has its place in it,
      // so one from after the move is told from one before.
      const accessOf = (id: string | null) => (id ? client.pages.access(orgId, id) : Promise.resolve(null));
      const within = waiting();
      const asked = accessOf(row.id);
      // Under another page than the row says: can this person open that one?
      const other = asked.then((own) => {
        const id = own?.place?.parentId ?? null;
        return !pending && id !== null && id !== row.parentId && id !== to.parentId ? accessOf(id).then(() => true) : false;
      });
      const answers = Promise.all([within(asked), within(accessOf(row.parentId)), within(accessOf(intent.parentId)), within(other)]);
      if (!(await move(intent, row))) return;
      const [ownOrNull, above, into, canOpen = false] = await answers;
      const own = ownOrNull ?? undefined;

      const { sentence, unknown, from } = moveOutcome({ row, pending, atTop, to, own, above, into, canOpen, teamspaces: teamspaces ?? [], workspace: workspace.name });
      if (quiet && !sentence && !unknown) return;
      const back = from && moveBack({ id: row.id, ...from }, from.parentId === row.parentId ? level : siblings(from.parentId, from.teamspaceId));
      toast([`Moved to ${where}.`, sentence ?? (unknown ? "Who can read it follows its new place." : ""), back ? "" : "This can't be undone here."].filter(Boolean).join(" "), {
        long: true,
        ...(back ? { action: { label: "Undo", onSelect: () => void move(back, { ...row, ...to }) } } : {}),
      });
    };

    /** Out of the page or teamspace it is in, to Meetings. */
    const toMeetings = (page: PublicPage): Promise<void> => place(page, { id: page.id, parentId: null, teamspaceId: null }, "Meetings");

    return {
      place,
      toMeetings,
      isMeeting: (page: PublicPage) => isMeetingPage(qc, orgId, page),
      /** Something dropped on the tree. An ordinary page says something only when more people can read it, or may. */
      drop: (page: PublicPage, intent: MoveIntent, where: string): void => {
        const stays = page.parentId === intent.parentId && (intent.parentId !== null || (intent.teamspaceId ?? page.teamspaceId ?? null) === (page.teamspaceId ?? null));
        if (!isMeetingPage(qc, orgId, page)) void (stays ? move(intent, page) : place(page, intent, where, { quiet: true }));
        else if (!landsUnfiled(page, intent)) void (stays ? move(intent, page) : place(page, intent, where));
        // The top of Pages holds no meetings: it goes to Meetings, or is there.
        else if (!isUnfiled(page)) void toMeetings(page);
        else toast("Meetings are kept under Meetings. Drop this one on a page to file it there.", { long: true });
      },
      /** A page's name for the toast. */
      nameOf: (id: string) => pageTitle(findCached(qc, orgId, id)),
    };
  }, [client, qc, orgId, toast, move, teamspaces, workspace.name]);
}
