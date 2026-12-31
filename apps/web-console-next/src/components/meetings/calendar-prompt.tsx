"use client";

import * as React from "react";
import { X } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { askHeadline, attendeeSummary, dismissEvent, eventToAskAbout, readDismissed } from "@/lib/calendar";
import { hasActiveCalendar, useCalendarAccounts, useDayEvents, useMeetingForEvent, useTakeNotes } from "./use-calendar";

/** The time now, every 30 seconds and when the tab comes back. */
function useClock(): Date {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

/**
 * The ask (keeper-meetings KG-15): when a meeting from the member's calendar
 * is starting, a card offers "Take notes and record". Asked once per event:
 * "Not now" (or taking notes) keeps it from coming back. Nothing is recorded
 * until the member says so, and Record still shows the consent notice the
 * first time. With the tab in the background and notifications already
 * allowed, a system notification says the same; Keeper never asks for that
 * permission here.
 */
export function CalendarPrompt() {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const now = useClock();
  const accounts = useCalendarAccounts(orgId);
  const active = hasActiveCalendar(accounts.data);
  const events = useDayEvents(orgId, now, active);
  const takeNotes = useTakeNotes(orgId, workspace.slug);
  const [dismissed, setDismissed] = React.useState<Set<string>>(() => readDismissed(new Date()));
  const [busy, setBusy] = React.useState(false);

  const candidate = active ? eventToAskAbout(events.data?.events ?? [], now, dismissed, () => false) : null;
  const meeting = useMeetingForEvent(orgId, candidate?.key ?? null);
  // KG-21: offline the lookup waits (paused); with nothing known of a meeting
  // for the event, ask anyway — the meeting would be made through the outbox.
  const known = meeting.isSuccess || meeting.fetchStatus === "paused";
  const event = candidate && known && !meeting.data ? candidate : null;

  const dismiss = React.useCallback((key: string) => {
    dismissEvent(key, new Date());
    setDismissed(readDismissed(new Date()));
  }, []);

  // In the background: one system notification per event, if already allowed.
  const notified = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!event || notified.current === event.key) return;
    if (typeof document === "undefined" || !document.hidden) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    notified.current = event.key;
    try {
      const n = new Notification(askHeadline(event, new Date()), {
        body: "Open Keeper to take notes and record.",
        tag: `keeper-calendar-${event.key}`,
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Some browsers only allow notifications from a service worker.
    }
  }, [event]);

  if (!event) return null;

  const run = async (record: boolean) => {
    setBusy(true);
    dismiss(event.key);
    try {
      await takeNotes(event, { record });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Meeting starting"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 max-md:bottom-[84px] w-[min(360px,calc(100vw-2rem))] rounded-lg border bg-popover p-4 text-popover-foreground shadow-float"
    >
      <div className="flex items-start gap-3">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{askHeadline(event, now)}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{attendeeSummary(event)}</p>
        </div>
        <Button size="icon" variant="quiet" aria-label="Not now" onClick={() => dismiss(event.key)}>
          <X aria-hidden />
        </Button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy} onClick={() => void run(true)}>
          Take notes and record
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(false)}>
          Just take notes
        </Button>
        {event.conferenceUrl ? (
          <Button asChild size="sm" variant="quiet">
            <a href={event.conferenceUrl} target="_blank" rel="noreferrer noopener">
              Join call
            </a>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
