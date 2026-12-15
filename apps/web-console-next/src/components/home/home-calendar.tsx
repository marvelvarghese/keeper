"use client";

import * as React from "react";
import { Video } from "lucide-react";
import type { CalendarEvent } from "@saas/contracts/calendar";
import { useFrame } from "@/components/app/frame-context";
import {
  hasActiveCalendar,
  useCalendarAccounts,
  useConnectCalendar,
  useDayEvents,
  useMeetingForEvent,
  useTakeNotes,
} from "@/components/meetings/use-calendar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { attendeeSummary, eventPhase, eventTimeRange, todaysMeetings } from "@/lib/calendar";
import { cn } from "@/lib/cn";

/**
 * Home → Today's meetings (keeper-meetings KG-15): the member's events of the
 * day from their connected calendar, each with Take notes. Without a
 * calendar, one line offers to connect it; where none can be connected, the
 * section is not shown.
 */
export function HomeCalendar({ now }: { now: Date }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const { connect, connecting } = useConnectCalendar(orgId);
  const accounts = useCalendarAccounts(orgId, connecting ? 2000 : false);
  const active = hasActiveCalendar(accounts.data);
  const events = useDayEvents(orgId, now, active);
  const takeNotes = useTakeNotes(orgId, workspace.slug);

  if (accounts.isLoading || accounts.isError) return null;
  const available = accounts.data?.available ?? [];

  if (!active) {
    if (!available.includes("google")) return null;
    return (
      <section className="mt-12" aria-labelledby="calendar-heading">
        <h2 id="calendar-heading" className="mb-3 text-xs font-medium text-muted-foreground">
          Today&apos;s meetings
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">Connect your calendar to see today&apos;s meetings here.</span>
          <Button size="sm" variant="secondary" loading={connecting} onClick={() => void connect("google")}>
            Connect Google Calendar
          </Button>
        </div>
      </section>
    );
  }

  const list = todaysMeetings(events.data?.events ?? []);
  const reconnect = (events.data?.problems ?? []).some((p) => p.reason === "reconnect");

  return (
    <section className="mt-12" aria-labelledby="calendar-heading">
      <h2 id="calendar-heading" className="mb-3 text-xs font-medium text-muted-foreground">
        Today&apos;s meetings
      </h2>
      {reconnect ? (
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <span>Keeper can&apos;t read your calendar any more.</span>
          <Button size="sm" variant="secondary" loading={connecting} onClick={() => void connect("google")}>
            Reconnect
          </Button>
        </div>
      ) : null}
      {events.isLoading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full rounded-sm" />
          ))}
        </div>
      ) : list.length === 0 ? (
        <p className="text-sm text-faint">{reconnect ? null : "No more meetings today"}</p>
      ) : (
        <ul className="-mx-2">
          {list.map((e) => (
            <EventRow key={e.key} orgId={orgId} event={e} now={now} onTakeNotes={takeNotes} />
          ))}
        </ul>
      )}
    </section>
  );
}

function EventRow({
  orgId,
  event,
  now,
  onTakeNotes,
}: {
  orgId: string;
  event: CalendarEvent;
  now: Date;
  onTakeNotes: (event: CalendarEvent, opts?: { record?: boolean }) => Promise<unknown>;
}) {
  const phase = eventPhase(event, now);
  const meeting = useMeetingForEvent(orgId, event.key);
  const [busy, setBusy] = React.useState(false);
  const run = async (record: boolean) => {
    setBusy(true);
    try {
      await onTakeNotes(event, { record });
    } finally {
      setBusy(false);
    }
  };
  const live = phase === "now" || phase === "soon";

  return (
    <li
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-2 text-sm hover:bg-hover",
        phase === "past" && "text-muted-foreground",
      )}
    >
      <span className="w-[104px] shrink-0 tabular-nums text-muted-foreground">{eventTimeRange(event)}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2">
          {phase === "now" ? <span className="h-2 w-2 shrink-0 rounded-full bg-destructive" aria-label="Happening now" /> : null}
          <span className="truncate font-medium text-foreground">{event.title}</span>
        </span>
        <span className="truncate text-xs text-muted-foreground">{attendeeSummary(event)}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {event.conferenceUrl && phase !== "past" ? (
          <Button asChild size="sm" variant="quiet">
            <a href={event.conferenceUrl} target="_blank" rel="noreferrer noopener" aria-label={`Join ${event.title}`}>
              <Video aria-hidden />
              Join
            </a>
          </Button>
        ) : null}
        {meeting.data ? (
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void run(false)}>
            Open notes
          </Button>
        ) : live ? (
          <Button size="sm" loading={busy} onClick={() => void run(true)}>
            Take notes and record
          </Button>
        ) : (
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void run(false)}>
            Take notes
          </Button>
        )}
      </span>
    </li>
  );
}
