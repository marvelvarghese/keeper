"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GetMeetingPrefsResponse, PutEventPrefsRequest, UpdateMeetingPrefsRequest } from "@saas/contracts/meetings";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

/** KG-25: the member's meeting settings, and their choices for these events. */
export function useMeetingPrefs(orgId: string, eventKeys: readonly string[] = []) {
  const { client } = useSession();
  const keys = [...eventKeys].sort();
  return useQuery<GetMeetingPrefsResponse>({
    queryKey: qk.meetingPrefs(orgId, keys.join(",")),
    queryFn: () => client.meetings.prefs.get(orgId, keys),
    staleTime: 5 * 60_000,
  });
}

/** Change some settings; every cached copy is refreshed after. */
export function useUpdateMeetingPrefs(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (patch: UpdateMeetingPrefsRequest) => client.meetings.prefs.update(orgId, patch),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...qk.meetings(orgId), "prefs"] }),
    onError: () => toast("Couldn't save that setting"),
  });
}

/** Set one event's choice. */
export function useSetEventPrefs(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ eventKey, prefs }: { eventKey: string; prefs: PutEventPrefsRequest }) =>
      client.meetings.prefs.setEvent(orgId, eventKey, prefs),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...qk.meetings(orgId), "prefs"] }),
    onError: () => toast("Couldn't save that change"),
  });
}
