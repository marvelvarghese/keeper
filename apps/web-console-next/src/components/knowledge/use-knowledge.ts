"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { KnowledgeResponse, MeetingPeopleResponse } from "@saas/contracts/knowledge";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

/** KE-1: the member's own People, Companies and Tasks. */
export function useKnowledge(orgId: string) {
  const { client } = useSession();
  return useQuery<KnowledgeResponse>({ queryKey: qk.knowledge(orgId), queryFn: () => client.knowledge.get(orgId), staleTime: 60_000, retry: 1 });
}

/** Runs a change and shows what it answered; the page tree may have new pages in it. */
export function useKnowledgeChange(orgId: string) {
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const run = React.useCallback(
    async (change: () => Promise<KnowledgeResponse>): Promise<KnowledgeResponse> => {
      setBusy(true);
      try {
        const data = await change();
        qc.setQueryData(qk.knowledge(orgId), data);
        void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
        // KE-5: to-dos move into Tasks once there is one.
        void qc.invalidateQueries({ queryKey: [...qk.meetings(orgId), "todos"] });
        return data;
      } finally {
        setBusy(false);
      }
    },
    [qc, orgId],
  );
  return { run, busy };
}

/** KE-2: past meetings whose people could be added; asked again while some are being read. */
export function useMeetingPeople(orgId: string) {
  const { client } = useSession();
  return useQuery<MeetingPeopleResponse>({
    queryKey: qk.meetingPeople(orgId),
    queryFn: () => client.meetings.people(orgId),
    staleTime: 60_000,
    retry: 1,
    refetchInterval: (query) => ((query.state.data?.waiting ?? 0) > 0 ? 30_000 : false),
  });
}

/** The member said yes to their past meetings. */
export function useAddPast(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [adding, setAdding] = React.useState(false);
  const add = React.useCallback(async () => {
    setAdding(true);
    try {
      qc.setQueryData(qk.meetingPeople(orgId), await client.meetings.usePastPeople(orgId));
      toast("Adding them over the next few minutes");
    } catch {
      toast("Couldn't start. Try again.");
    } finally {
      setAdding(false);
    }
  }, [client, orgId, qc, toast]);
  return { add, adding };
}
