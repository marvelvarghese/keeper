"use client";

import * as React from "react";
import Link from "next/link";
import type { CalendarEvent } from "@saas/contracts/calendar";
import { useFrame } from "@/components/app/frame-context";
import { hasActiveCalendar, useCalendarAccounts, useDayEvents, useTakeNotes } from "@/components/meetings/use-calendar";
import { cn } from "@/lib/cn";
import { clockOf } from "@/lib/day";
import { dayMeetings } from "@/lib/day-strip";
import { workspaceMeetingsPath } from "@/lib/routes";
import { HOME_HEADING } from "./home-view";

/**
 * Today's meetings beside what is to do, with a line for now (KL-3). One opens
 * its notepad. From 768px up, where there is a calendar with a meeting in it.
 */
export function HomeMeetings({ now }: { now: Date }) {
  const { workspace } = useFrame();
  const accounts = useCalendarAccounts(workspace.id);
  const events = useDayEvents(workspace.id, now, hasActiveCalendar(accounts.data));
  const open = useTakeNotes(workspace.id, workspace.slug);
  const { meetings, nowAt } = React.useMemo(() => dayMeetings(events.data?.events ?? [], now), [events.data, now]);
  if (meetings.length === 0) return null;
  const line = (
    <li key="now" className="home-now" aria-label={`Now, ${clockOf(now.toISOString())}`}>
      {clockOf(now.toISOString())}
    </li>
  );
  return (
    <section className="mt-11 max-md:hidden" aria-labelledby="meetings-heading">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="meetings-heading" className={HOME_HEADING}>
          Meetings
        </h2>
        <Link href={workspaceMeetingsPath(workspace.slug)} className="text-sm font-semibold text-muted-foreground underline-offset-[3px] hover:text-foreground hover:underline">
          Week
        </Link>
      </div>
      <ul className="-mx-3">
        {meetings.map((e, i) => (
          <React.Fragment key={e.key}>
            {i === nowAt ? line : null}
            <li>
              <button
                type="button"
                onClick={() => void open(e as CalendarEvent)}
                className={cn("flex w-full items-start gap-3.5 rounded-xl px-3 py-2 text-left hover:bg-hover", new Date(e.endsAt) <= now && "text-muted-foreground")}
              >
                <span className="w-11 shrink-0 pt-px text-[15px] font-bold tabular-nums">{clockOf(e.startsAt)}</span>
                <span className="min-w-0 flex-1 break-words text-base font-semibold">{e.title || "Untitled"}</span>
              </button>
            </li>
          </React.Fragment>
        ))}
        {nowAt === meetings.length ? line : null}
      </ul>
    </section>
  );
}
