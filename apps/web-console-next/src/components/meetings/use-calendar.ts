"use client";

// The member's calendar (keeper-meetings KG-15): the queries and actions the
// Settings block, Today and the "starting now" prompt share.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { CalendarEvent, CalendarProviderId, ListCalendarAccountsResponse } from "@saas/contracts/calendar";
import type { GetMeetingPrefsResponse, PublicMeeting } from "@saas/contracts/meetings";
import { useToast } from "@/components/ui/toast";
import { createPkce, dayWindow, rememberConnect, requestRecordOnOpen } from "@/lib/calendar";
import { comingMeeting, comingWindow } from "@/lib/day";
import { shouldRecord } from "@/lib/meeting-prefs";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useCreateMeeting } from "./use-meetings";

/** `YYYY-MM-DD` of the reader's own day. */
function localDay(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The member's own connections. `pollMs` while a connect window is open. */
export function useCalendarAccounts(orgId: string, pollMs: number | false = false) {
  const { client } = useSession();
  return useQuery<ListCalendarAccountsResponse>({
    queryKey: qk.calendarAccounts(orgId),
    queryFn: () => client.integrations.calendar.accounts(orgId),
    staleTime: 5 * 60_000,
    refetchInterval: pollMs,
    retry: 1,
  });
}

export function hasActiveCalendar(data: ListCalendarAccountsResponse | undefined): boolean {
  return (data?.accounts ?? []).some((a) => a.status === "active");
}

/** The member's events of `now`'s day, refreshed every five minutes. */
export function useDayEvents(orgId: string, now: Date, enabled: boolean) {
  const { client } = useSession();
  const day = localDay(now);
  return useQuery({
    queryKey: qk.calendarEvents(orgId, day),
    queryFn: () => client.integrations.calendar.events(orgId, dayWindow(now)),
    enabled,
    staleTime: 2 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** KE-9: the next meeting with someone in the days after `now`'s, for when today has none left. */
export function useComingMeeting(orgId: string, now: Date, enabled: boolean): CalendarEvent | null {
  const { client } = useSession();
  const q = useQuery({
    queryKey: qk.calendarEvents(orgId, `after ${localDay(now)}`),
    queryFn: () => client.integrations.calendar.events(orgId, comingWindow(now)),
    enabled,
    staleTime: 10 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: 1,
  });
  return React.useMemo(() => (enabled ? comingMeeting(q.data?.events ?? []) : null), [enabled, q.data]);
}

/**
 * Connect a calendar: the popup opens on the click (so no blocker stops it),
 * then goes to the provider's consent page. The provider returns it to
 * `/calendar/connected`, which completes the connection as this member with
 * the PKCE verifier kept here; this side polls until it is active or the
 * popup has been closed a few seconds.
 */
export function useConnectCalendar(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [connecting, setConnecting] = React.useState(false);

  const connect = React.useCallback(
    async (provider: CalendarProviderId) => {
      const popup = window.open("about:blank", "keeper-calendar", "popup,width=520,height=680");
      setConnecting(true);
      const startedAt = Date.now();
      try {
        const pkce = await createPkce();
        const { authorizeUrl } = await client.integrations.calendar.connect(orgId, provider, {
          codeChallenge: pkce.challenge,
          appOrigin: window.location.origin,
        });
        rememberConnect({ orgId, provider, verifier: pkce.verifier }, new Date());
        if (popup && !popup.closed) popup.location.href = authorizeUrl;
        else window.location.assign(authorizeUrl);
        const deadline = Date.now() + 10 * 60_000;
        let closedAt: number | null = null;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1500));
          const fresh = await client.integrations.calendar.accounts(orgId).catch(() => null);
          const account = fresh?.accounts.find((a) => a.provider === provider);
          // Connected by THIS attempt: a reconnect must not count the old connection.
          if (fresh && account?.status === "active" && account.connectedAt && Date.parse(account.connectedAt) >= startedAt - 5000) {
            qc.setQueryData(qk.calendarAccounts(orgId), fresh);
            void qc.invalidateQueries({ queryKey: ["calendar", orgId, "events"] });
            toast("Calendar connected");
            return true;
          }
          if (popup?.closed) {
            closedAt ??= Date.now();
            // The callback page closes itself after 2.5 s; give the row a moment.
            if (Date.now() - closedAt > 5000) break;
          }
        }
        void qc.invalidateQueries({ queryKey: qk.calendarAccounts(orgId) });
        return false;
      } catch {
        popup?.close();
        toast("Couldn't start connecting your calendar");
        return false;
      } finally {
        setConnecting(false);
      }
    },
    [client, orgId, qc, toast],
  );

  return { connect, connecting };
}

export function useDisconnectCalendar(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  return React.useCallback(
    async (provider: CalendarProviderId) => {
      try {
        await client.integrations.calendar.disconnect(orgId, provider);
        toast("Calendar disconnected");
      } catch {
        toast("Couldn't disconnect your calendar");
      } finally {
        void qc.invalidateQueries({ queryKey: ["calendar", orgId] });
      }
    },
    [client, orgId, qc, toast],
  );
}

/**
 * The member's meeting for an event, if they made one. Cached per event;
 * a failed lookup (offline) reads as none.
 */
export function useMeetingForEvent(orgId: string, key: string | null) {
  const { client } = useSession();
  return useQuery<PublicMeeting | null>({
    queryKey: qk.meetingByCalendarEvent(orgId, key ?? ""),
    queryFn: () => client.meetings.getByCalendarEvent(orgId, key!).catch(() => null),
    enabled: key !== null,
    staleTime: 60_000,
  });
}

/**
 * Take notes on an event: open its meeting if the member already made one,
 * else make it. `record` starts recording as the page opens.
 */
export function useTakeNotes(orgId: string, workspaceSlug: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const create = useCreateMeeting(orgId, workspaceSlug);

  return React.useCallback(
    async (event: CalendarEvent, opts: { record?: boolean } = {}) => {
      // KG-25: Take notes records when asked, or when the member's settings
      // say this event records on its own. A settings read that fails asks
      // for nothing extra.
      let record = opts.record === true;
      if (!record) {
        const prefs = await qc
          .fetchQuery<GetMeetingPrefsResponse>({
            queryKey: qk.meetingPrefs(orgId, event.key),
            queryFn: () => client.meetings.prefs.get(orgId, [event.key]),
            staleTime: 60_000,
          })
          .catch(() => null);
        record = shouldRecord(event, prefs?.prefs, prefs?.events.find((e) => e.eventKey === event.key));
      }
      const cached = qc.getQueryData<PublicMeeting | null>(qk.meetingByCalendarEvent(orgId, event.key));
      const existing =
        cached ??
        (typeof navigator === "undefined" || navigator.onLine
          ? await client.meetings.getByCalendarEvent(orgId, event.key).catch(() => null)
          : null);
      if (existing) {
        // An automatic recording starts only on a meeting that never recorded;
        // asking for one by hand (Take notes and record) may resume.
        if (opts.record === true || (record && existing.state === "idle")) requestRecordOnOpen(existing.pageId);
        router.push(pagePath(workspaceSlug, existing.pageId));
        return existing;
      }
      return create({ event, record });
    },
    [client, create, orgId, qc, router, workspaceSlug],
  );
}
