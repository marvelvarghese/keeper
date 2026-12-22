"use client";

import { useQuery } from "@tanstack/react-query";
import type { CalendarEvent } from "@saas/contracts/calendar";
import type { DayResponse } from "@saas/contracts/meetings";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { dayEventsBody, eventsSignature } from "@/lib/day";
import { localDay, tzOffsetMinutes } from "@/lib/todos";

/**
 * KG-28: the member's day — the brief, what changed, the next meeting and
 * yesterday in short. Asked again whenever today's events change, after a
 * to-do changes (the to-do actions invalidate it), every two minutes and when
 * the tab comes back; the server rewrites the brief only when what it is
 * written from changed.
 */
export function useDay(orgId: string, now: Date, events: readonly CalendarEvent[] | undefined, unread: boolean, ready: boolean) {
  const { client } = useSession();
  const day = localDay(now);
  return useQuery<DayResponse>({
    queryKey: qk.day(orgId, day, `${eventsSignature(events ?? [])}${unread ? "|unread" : ""}`),
    queryFn: () => client.meetings.day(orgId, { day, tz: tzOffsetMinutes(now), events: dayEventsBody(events ?? []), ...(unread ? { calendarUnread: true } : {}) }),
    enabled: ready,
    staleTime: 30_000,
    refetchInterval: 2 * 60_000,
    refetchOnWindowFocus: true,
    placeholderData: (previous) => previous,
  });
}
