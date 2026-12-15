"use client";

import * as React from "react";
import type { CalendarEvent } from "@saas/contracts/calendar";
import { useFrame } from "@/components/app/frame-context";
import { hasActiveCalendar, useCalendarAccounts, useDayEvents, useTakeNotes } from "@/components/meetings/use-calendar";
import { cn } from "@/lib/cn";
import { hhmm, planSlots, STRIP_DEFAULTS, stripPercent } from "@/lib/day-strip";
import { isLate, localDay } from "@/lib/todos";
import { useTodos } from "./use-todos";

const HOURS = Array.from({ length: STRIP_DEFAULTS.endHour - STRIP_DEFAULTS.startHour + 1 }, (_, i) => STRIP_DEFAULTS.startHour + i);

/**
 * Home → Today (KG-29): 08:00 to 18:00 with today's events on top, a
 * suggested time for each open to-do underneath, and a line at the time now.
 * Choosing a suggested time picks out its to-do in the list; an event with
 * other people opens its notepad. Nothing is written to the calendar.
 */
export function HomeDayStrip({ now, selected, onSelect }: { now: Date; selected: string | null; onSelect: (todoId: string | null) => void }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const today = localDay(now);
  const accounts = useCalendarAccounts(orgId);
  const events = useDayEvents(orgId, now, hasActiveCalendar(accounts.data));
  const todos = useTodos(orgId, today);
  const takeNotes = useTakeNotes(orgId, workspace.slug);

  const timed = React.useMemo(() => (events.data?.events ?? []).filter((e) => !e.allDay && !e.declined), [events.data]);
  const slots = React.useMemo(
    () =>
      planSlots(
        timed,
        (todos.data?.todos ?? []).filter((t) => !t.doneAt).map((t) => ({ id: t.id, text: t.text, late: isLate(t, today) })),
        now,
      ),
    [timed, todos.data, now, today],
  );
  if (timed.length === 0 && slots.length === 0) return null;

  const nowPct = stripPercent(now, now);
  const nowShown = nowPct > 0 && nowPct < 100;
  const place = (start: Date, end: Date) => {
    const left = stripPercent(start, now);
    return { left: `${left}%`, width: `${Math.max(stripPercent(end, now) - left, 1.2)}%` };
  };

  return (
    <section className="mt-10" aria-labelledby="strip-heading">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="strip-heading" className="text-xs font-medium text-muted-foreground">
          Today
        </h2>
        {slots.length > 0 ? <span className="text-xs text-faint">Suggested times for your to-dos, in the gaps</span> : null}
      </div>
      <div className="relative select-none pb-5">
        <div className="relative h-4 text-[11px] tabular-nums text-faint" aria-hidden>
          {HOURS.map((h) => (
            <span key={h} className="absolute -translate-x-1/2 first:translate-x-0 last:-translate-x-full" style={{ left: `${((h - HOURS[0]!) / (HOURS.length - 1)) * 100}%` }}>
              {String(h).padStart(2, "0")}:00
            </span>
          ))}
        </div>
        <div className="relative mt-1 rounded-md border bg-[rgba(55,53,47,0.03)]">
          <div className="pointer-events-none absolute inset-0" aria-hidden>
            {HOURS.slice(1, -1).map((h) => (
              <span key={h} className="absolute inset-y-0 w-px bg-[rgba(55,53,47,0.06)]" style={{ left: `${((h - HOURS[0]!) / (HOURS.length - 1)) * 100}%` }} />
            ))}
          </div>
          <ul className="relative h-9" aria-label="Today's events">
            {timed.map((e) => {
              const start = new Date(e.startsAt);
              const end = new Date(e.endsAt);
              if (end <= start || stripPercent(end, now) <= 0 || stripPercent(start, now) >= 100) return null;
              const withOthers = e.attendees.some((a) => !a.self);
              const past = end <= now;
              const label = `${hhmm(start)}–${hhmm(end)} ${e.title || "Busy"}`;
              return (
                <li key={e.key} className="absolute top-1 bottom-1 px-px" style={place(start, end)}>
                  <button
                    type="button"
                    title={label}
                    aria-label={withOthers ? `${label}, open the notepad` : label}
                    disabled={!withOthers}
                    onClick={() => void takeNotes(e as CalendarEvent)}
                    className={cn(
                      "flex h-full w-full items-center overflow-hidden rounded-sm px-1.5 text-left text-xs",
                      withOthers ? "bg-primary/15 text-foreground hover:bg-primary/25" : "border border-dashed text-muted-foreground",
                      past && "opacity-55",
                    )}
                  >
                    <span className="truncate">{e.title || "Busy"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <ul className="relative h-8 border-t border-dashed" aria-label="Suggested times for your to-dos">
            {slots.map((s) => {
              const active = selected === s.todoId;
              return (
                <li key={s.todoId} className="absolute top-1 bottom-1 px-px" style={place(s.start, s.end)}>
                  <button
                    type="button"
                    title={`${hhmm(s.start)} ${s.text}`}
                    aria-label={`${hhmm(s.start)}: ${s.text}`}
                    aria-pressed={active}
                    onClick={() => onSelect(active ? null : s.todoId)}
                    className={cn(
                      "flex h-full w-full items-center overflow-hidden rounded-sm border px-1.5 text-left text-xs",
                      active ? "border-primary bg-primary text-primary-foreground" : "border-primary/40 bg-background text-muted-foreground hover:border-primary hover:text-foreground",
                    )}
                  >
                    <span className="truncate">{s.text}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {nowShown ? (
            <span className="pointer-events-none absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-destructive" style={{ left: `${nowPct}%` }} aria-hidden />
          ) : null}
        </div>
        {nowShown ? (
          <span className="absolute bottom-0 -translate-x-1/2 text-[11px] font-medium tabular-nums text-destructive-strong" style={{ left: `${nowPct}%` }}>
            Now {hhmm(now)}
          </span>
        ) : null}
      </div>
    </section>
  );
}
