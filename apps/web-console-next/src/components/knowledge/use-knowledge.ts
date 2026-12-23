"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { KnowledgeResponse } from "@saas/contracts/knowledge";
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
        return data;
      } finally {
        setBusy(false);
      }
    },
    [qc, orgId],
  );
  return { run, busy };
}
