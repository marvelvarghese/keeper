"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { GetPageAccessResponse, PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { usePageActions } from "@/components/pages/use-pages";
import { useTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { useToast } from "@/components/ui/toast";
import { audienceOf, isMeetingPage, isUnfiled, landsUnfiled, moveBack, nowReadableBy, type Audience } from "@/lib/meetings/filing";
import { outboxFor } from "@/lib/outbox-runtime";
import { applyOptimistic, cachedChildren, findCached, seedPageRecords } from "@/lib/page-cache";
import { pageTitle, type MoveIntent } from "@/lib/page-tree";
import { useSession } from "@/lib/session";

/** How long the server is waited for: where the page is, before it goes; who can read it, for the words after. */
const WAIT_MS = 2000;

function within<T>(asked: Promise<T>): Promise<T | undefined> {
  const late = new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), WAIT_MS));
  return Promise.race([asked.catch(() => undefined), late]);
}

const FOLLOWS = " Who can read it follows its new place.";

/**
 * KG-33: moves that say where the page went, with Undo, and who can read it
 * now when more people can. The page moves at once; the words wait.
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
     * Where the page really is. A meeting's row says "at the top" also for one
     * under a page the member cannot open, so that is asked before it leaves:
     * who could read it before, and whether it can go back, hang on it.
     */
    const placeOf = async (page: PublicPage): Promise<{ page: PublicPage; access?: GetPageAccessResponse; known: boolean }> => {
      const inTree = cachedChildren(qc, orgId, page.parentId, page.teamspaceId ?? null)?.some((p) => p.id === page.id && p.position !== "");
      const madeHere = outboxFor(orgId)?.isPendingCreate(page.id) ?? false;
      if (!isUnfiled(page) || !isMeetingPage(qc, orgId, page) || madeHere) return { page, known: true };
      const [record, access] = (await within(Promise.all([client.pages.get(orgId, page.id), client.pages.access(orgId, page.id)]))) ?? [];
      if (!record || !access) return { page, known: inTree === true };
      return { page: { ...page, parentId: record.page.parentId, teamspaceId: record.page.teamspaceId ?? null }, access, known: true };
    };

    /**
     * Move it, then say so. `where`: "Meetings", a page's title or a
     * teamspace's name; `under`: the page, when the caller has it. `quiet`:
     * only when more people can read it.
     */
    const place = async (row: PublicPage, intent: MoveIntent, where: string, { under, quiet = false }: { under?: PublicPage; quiet?: boolean } = {}): Promise<void> => {
      // A page found by search need not be in the tree.
      seedPageRecords(qc, orgId, under ? [row, under] : [row]);
      const siblings = cachedChildren(qc, orgId, row.parentId, row.teamspaceId ?? null) ?? [];
      const target = intent.parentId ? findCached(qc, orgId, intent.parentId) : undefined;
      const section = intent.parentId ? (target?.teamspaceId ?? null) : intent.teamspaceId !== undefined ? intent.teamspaceId : (row.teamspaceId ?? null);

      // Shown at once; sent when it is known where from.
      applyOptimistic(qc, orgId, { kind: "page.move", ...intent, ...(isMeetingPage(qc, orgId, row) ? { meeting: true } : {}) }, { page: row });
      const from = await placeOf(row);
      const parent = from.page.parentId;
      const parentHidden = parent !== null && row.parentId === null;

      // Of the two places, which are the same before and after; its own shares go with it.
      const accessOf = (id: string | null) => (id ? client.pages.access(orgId, id) : Promise.resolve(null));
      const asked = within(Promise.all([parentHidden ? Promise.resolve(null) : accessOf(parent), accessOf(intent.parentId), from.access ?? client.pages.access(orgId, row.id)]));
      const [answers, ok] = await Promise.all([asked, move(intent, row)]);
      if (!ok) return;

      const readers = (): { sentence: string; more: boolean } => {
        if (!answers || !from.known) return { sentence: FOLLOWS, more: false };
        const [above, into, own] = answers;
        // Restricted itself, it takes that along: nobody new reads it.
        if (own.restricted?.inherited === false) return { sentence: "", more: false };
        if (into && into.published === undefined) return { sentence: FOLLOWS, more: false };
        const place = parentHidden ? own : above;
        const before: Audience = audienceOf(from.page.teamspaceId ?? null, place);
        const kept = own.entries.filter((e) => e.from === row.id);
        const now = nowReadableBy({ ...before, shared: [...before.shared, ...audienceOf(null, { ...own, entries: kept }).shared], published: before.published }, audienceOf(section, into), teamspaces ?? [], workspace.name);
        return { sentence: now ? ` ${now}` : "", more: now !== null };
      };
      const { sentence, more } = readers();
      if (quiet && !more) return;
      // Not back to a place that is not known, or that the member cannot open.
      const undo = from.known && !parentHidden;
      toast(`Moved to ${where}.${sentence}${parentHidden ? " It was under a page you can't open, so it can't be put back." : ""}`, {
        long: true,
        ...(undo ? { action: { label: "Undo", onSelect: () => void move(moveBack(from.page, siblings), { ...from.page, parentId: intent.parentId, teamspaceId: section }) } } : {}),
      });
    };

    /** Out of the page or teamspace it is in, to Meetings. */
    const toMeetings = (page: PublicPage): Promise<void> => place(page, { id: page.id, parentId: null, teamspaceId: null }, "Meetings");

    return {
      place,
      toMeetings,
      isMeeting: (page: PublicPage) => isMeetingPage(qc, orgId, page),
      /** Something dropped on the tree. An ordinary page says something only when more people can read it. */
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
