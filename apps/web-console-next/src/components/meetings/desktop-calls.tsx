"use client";

// The main window's side of the desktop app noticing calls (keeper-meetings
// KG-20). The shell watches the microphone and opens the corner prompt; the
// prompt's Record arrives here as `call://record`, and this window — which
// has the workspace, the outbox and the recorder — makes the meeting (from
// the calendar event the prompt matched, if any) and records. `call://ended`
// lets the meeting bar offer to stop.

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CalendarEvent, ListCalendarEventsResponse } from "@saas/contracts/calendar";
import { useFrame } from "@/components/app/frame-context";
import { dayWindow } from "@/lib/calendar";
import { isDesktopApp, isMobileShell } from "@/lib/desktop";
import { CALL_ENDED_EVENT, CALL_RECORD_EVENT, tauriBridge, type CallPayload } from "@/lib/meetings/native-capture";
import { useSession } from "@/lib/session";
import { useTakeNotes } from "./use-calendar";
import { useCreateMeeting } from "./use-meetings";

/** Listen to one shell event while mounted, in the desktop app only. */
function useShellEvent<T>(event: typeof CALL_RECORD_EVENT | typeof CALL_ENDED_EVENT, handler: (payload: T) => void): void {
  const latest = React.useRef(handler);
  latest.current = handler;
  React.useEffect(() => {
    if (!isDesktopApp() || isMobileShell()) return;
    const bridge = tauriBridge();
    if (!bridge) return;
    let stop: (() => Promise<void>) | null = null;
    let gone = false;
    void bridge
      .listen<T>(event, (payload) => latest.current(payload))
      .then((off) => {
        if (gone) void off();
        else stop = off;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      void stop?.();
    };
  }, [event]);
}

/** Mounted once in the frame: the prompt's Record becomes a recording meeting. */
export function DesktopCallListener() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const takeNotes = useTakeNotes(workspace.id, workspace.slug);
  const create = useCreateMeeting(workspace.id, workspace.slug);

  useShellEvent<CallPayload>(CALL_RECORD_EVENT, (payload) => {
    void (async () => {
      let event: CalendarEvent | null = null;
      if (payload.event) {
        const now = new Date();
        const cached = qc
          .getQueriesData<ListCalendarEventsResponse>({ queryKey: ["calendar", workspace.id, "events"] })
          .flatMap(([, data]) => data?.events ?? []);
        event =
          cached.find((e) => e.key === payload.event) ??
          (await client.integrations.calendar
            .events(workspace.id, dayWindow(now))
            .then((r) => r.events.find((e) => e.key === payload.event) ?? null)
            .catch(() => null));
      }
      if (event) await takeNotes(event, { record: true });
      else await create({ title: `${payload.app.charAt(0).toUpperCase()}${payload.app.slice(1)} call`, record: true, call: true });
    })();
  });
  return null;
}

/** The meeting bar's offer to stop: true once the call ended while recording. */
export function useCallEnded(recording: boolean): { ended: string | null; dismiss: () => void } {
  const [ended, setEnded] = React.useState<string | null>(null);
  useShellEvent<CallPayload>(CALL_ENDED_EVENT, (payload) => {
    if (recording) setEnded(payload.app);
  });
  React.useEffect(() => {
    if (!recording) setEnded(null);
  }, [recording]);
  return { ended, dismiss: () => setEnded(null) };
}
