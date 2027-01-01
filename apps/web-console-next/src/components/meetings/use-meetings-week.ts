"use client";

import { useQuery } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";
import { startOfWeek, waitingForNotes, weekWindow } from "@/lib/meetings-week";
import { useSession } from "@/lib/session";
import { hasActiveCalendar, useCalendarAccounts } from "./use-calendar";

/** The workspace's meetings of the week `monday` starts (KG-24). */
export function useWeekMeetings(orgId: string, monday: Date, days = 5) {
  const { client } = useSession();
  const { from, to } = weekWindow(monday, days);
  return useQuery({
    queryKey: [...qk.meetingsWeek(orgId, from.toISOString()), days],
    queryFn: () => client.meetings.list(orgId, { from: from.toISOString(), to: to.toISOString(), limit: 100 }),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}

/** The member's calendar events of that week, when a calendar is connected. */
export function useWeekEvents(orgId: string, monday: Date, days = 5) {
  const { client } = useSession();
  const accounts = useCalendarAccounts(orgId);
  const active = hasActiveCalendar(accounts.data);
  const { from, to } = weekWindow(monday, days);
  const events = useQuery({
    queryKey: [...qk.calendarWeek(orgId, from.toISOString()), days],
    queryFn: () => client.integrations.calendar.events(orgId, { from, to }),
    enabled: active,
    staleTime: 2 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  return { accounts, active, events };
}

/** How many of this week's recorded meetings have no notes yet: the sidebar's count. */
export function useWaitingForNotesCount(orgId: string): number {
  const meetings = useWeekMeetings(orgId, startOfWeek(new Date()));
  return waitingForNotes(meetings.data?.meetings ?? []).length;
}
