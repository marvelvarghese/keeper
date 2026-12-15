"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Video } from "lucide-react";
import type { CalendarEvent } from "@saas/contracts/calendar";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { attendeeSummary } from "@/lib/calendar";
import { cn } from "@/lib/cn";
import {
  DAY_END_HOUR,
  DAY_START_HOUR,
  clock,
  nowPct,
  shiftWeek,
  startOfWeek,
  statusLine,
  waitingForNotes,
  weekDays,
  weekItems,
  weekLabel,
  type WeekItem,
} from "@/lib/meetings-week";
import { pagePath } from "@/lib/routes";
import { useConnectCalendar, useTakeNotes } from "./use-calendar";
import { useCreateMeeting } from "./use-meetings";
import { useWeekEvents, useWeekMeetings } from "./use-meetings-week";
import { useMeetingPrefs, useSetEventPrefs } from "./use-meeting-prefs";
import { useMeetingTemplates } from "./use-meetings";
import { shouldRecord } from "@/lib/meeting-prefs";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const HOURS = Array.from({ length: DAY_END_HOUR - DAY_START_HOUR }, (_, i) => DAY_START_HOUR + i);

/** The time now, refreshed once a minute and when the tab comes back. */
function useNow(): Date {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

/**
 * Meetings (KG-24): the week from the member's calendar beside the
 * workspace's meetings. A block that has a meeting page opens it; an event
 * without one offers Take notes. Under the week, the recorded meetings still
 * waiting for notes.
 */
export function MeetingsScreen() {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const now = useNow();
  const thisWeek = startOfWeek(now);
  const [monday, setMonday] = React.useState(thisWeek);
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null);

  const meetings = useWeekMeetings(orgId, monday);
  const { accounts, active, events } = useWeekEvents(orgId, monday);
  const { connect, connecting } = useConnectCalendar(orgId);
  const createMeeting = useCreateMeeting(orgId, workspace.slug);
  const takeNotes = useTakeNotes(orgId, workspace.slug);

  const items = React.useMemo(
    () => weekItems(monday, (events.data?.events ?? []) as CalendarEvent[], meetings.data?.meetings ?? []),
    [monday, events.data, meetings.data],
  );
  const waiting = React.useMemo(() => waitingForNotes(meetings.data?.meetings ?? []), [meetings.data]);
  const selected = items.find((i) => i.key === selectedKey) ?? null;
  const days = weekDays(monday);
  const isThisWeek = monday.getTime() === thisWeek.getTime();
  const todayIndex = isThisWeek ? (now.getDay() + 6) % 7 : -1;
  const now_ = nowPct(now);
  const loading = meetings.isLoading || (active && events.isLoading);
  const available = accounts.data?.available ?? [];
  const reconnect = (events.data?.problems ?? []).some((p) => p.reason === "reconnect");

  return (
    <div className="mx-auto w-full max-w-[1200px] px-6 pb-24 pt-8 md:px-10 md:pt-12">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-[26px] font-semibold leading-8 sm:text-[30px] sm:leading-9">Meetings</h1>
        <Button variant="secondary" onClick={() => void createMeeting()}>
          <span className="h-2 w-2 rounded-full bg-destructive" aria-hidden />
          Record now
        </Button>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <Button size="icon" variant="quiet" aria-label="Previous week" onClick={() => setMonday(shiftWeek(monday, -1))}>
          <ChevronLeft aria-hidden />
        </Button>
        <Button size="icon" variant="quiet" aria-label="Next week" onClick={() => setMonday(shiftWeek(monday, 1))}>
          <ChevronRight aria-hidden />
        </Button>
        <h2 className="text-base font-semibold">{weekLabel(monday)}</h2>
        {!isThisWeek ? (
          <Button size="sm" variant="link" className="ml-1" onClick={() => setMonday(thisWeek)}>
            Back to this week
          </Button>
        ) : null}
        {!accounts.isLoading && !active && available.includes("google") ? (
          <span className="ml-auto flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            Connect your calendar to see your week here.
            <Button size="sm" variant="secondary" loading={connecting} onClick={() => void connect("google")}>
              Connect Google Calendar
            </Button>
          </span>
        ) : reconnect ? (
          <span className="ml-auto flex items-center gap-2 text-sm">
            Keeper can&apos;t read your calendar any more.
            <Button size="sm" variant="secondary" loading={connecting} onClick={() => void connect("google")}>
              Reconnect
            </Button>
          </span>
        ) : null}
      </div>

      <div className="mt-4 flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1">
          <div className="overflow-x-auto">
            <div className="grid min-w-[640px] grid-cols-[48px_repeat(5,minmax(0,1fr))] border-t">
              <div />
              {days.map((d, i) => (
                <div key={i} className={cn("border-l px-2 py-2", i === todayIndex && "text-destructive-strong")}>
                  <div className="text-xs text-muted-foreground">{DAY_NAMES[i]}</div>
                  <div className="text-lg font-semibold leading-6">{d.getDate()}</div>
                </div>
              ))}
              <div className="relative h-[520px]">
                {HOURS.slice(1).map((h, i) => (
                  <span
                    key={h}
                    className="absolute right-2 -translate-y-1/2 text-[11px] text-faint"
                    style={{ top: `${((i + 1) / HOURS.length) * 100}%` }}
                  >
                    {String(h).padStart(2, "0")}:00
                  </span>
                ))}
              </div>
              {days.map((_, day) => (
                <div
                  key={day}
                  className={cn("relative h-[520px] border-l", day === todayIndex && "bg-sidebar")}
                  style={{
                    backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent calc(${100 / HOURS.length}% - 1px), var(--border) calc(${100 / HOURS.length}% - 1px), var(--border) ${100 / HOURS.length}%)`,
                  }}
                >
                  {loading ? (
                    <Skeleton className="absolute inset-x-1 top-[10%] h-12" />
                  ) : (
                    items
                      .filter((item) => item.day === day)
                      .map((item) => (
                        <Block key={item.key} item={item} selected={item.key === selectedKey} onSelect={() => setSelectedKey(item.key)} />
                      ))
                  )}
                  {day === todayIndex && now_ !== null ? (
                    <span aria-hidden className="pointer-events-none absolute inset-x-0 h-0.5 bg-destructive" style={{ top: `${now_}%` }}>
                      <span className="absolute -left-1 -top-[3px] h-2 w-2 rounded-full bg-destructive" />
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
          <Legend />

          <section className="mt-10" aria-labelledby="waiting-heading">
            <h2 id="waiting-heading" className="mb-2 text-xs font-medium text-muted-foreground">
              Waiting for notes
            </h2>
            {waiting.length === 0 ? (
              <p className="text-sm text-faint">{loading ? "" : "Every recorded meeting this week has notes."}</p>
            ) : (
              <ul className="-mx-2">
                {waiting.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-1.5 hover:bg-hover">
                    <span className="w-24 text-sm text-muted-foreground">
                      {DAY_NAMES[(new Date(m.startedAt ?? m.createdAt).getDay() + 6) % 7] ?? ""} {clock(new Date(m.startedAt ?? m.createdAt))}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{m.title || "Untitled meeting"}</span>
                    <Button asChild size="sm" variant="secondary">
                      <Link href={pagePath(workspace.slug, m.pageId)}>Write the notes</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="w-full shrink-0 rounded-lg border p-4 lg:sticky lg:top-4 lg:w-[300px]" aria-label="Selected meeting">
          {selected ? (
            <Selected
              orgId={orgId}
              item={selected}
              href={selected.meeting ? pagePath(workspace.slug, selected.meeting.pageId) : null}
              onTakeNotes={(record) => selected.event && void takeNotes(selected.event as CalendarEvent, record ? { record } : {})}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Choose a meeting in the week to see it here.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

const BLOCK: Record<WeekItem["status"], string> = {
  notes: "bg-hover text-muted-foreground",
  "needs-notes": "bg-primary/10 text-foreground",
  transcribing: "bg-primary/10 text-foreground",
  recording: "bg-destructive/15 text-destructive-strong",
  upcoming: "bg-primary/10 text-foreground",
  personal: "border border-dashed border-input text-muted-foreground",
};

function Block({ item, selected, onSelect }: { item: WeekItem; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      title={`${item.title}, ${clock(item.start)} to ${clock(item.end)}`}
      className={cn(
        "absolute inset-x-1 flex min-h-[22px] flex-col overflow-hidden rounded-sm px-1.5 py-0.5 text-left text-xs transition-colors",
        selected ? "bg-primary text-primary-foreground" : BLOCK[item.status],
      )}
      style={{ top: `${item.topPct}%`, height: `calc(${item.heightPct}% - 2px)` }}
    >
      <span className="truncate font-medium">{item.title}</span>
      <span className="truncate opacity-80">{item.status === "needs-notes" ? "Needs notes" : clock(item.start)}</span>
    </button>
  );
}

function Legend() {
  return (
    <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-sm bg-primary/10" aria-hidden />
        Meeting
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-sm bg-hover" aria-hidden />
        Notes written
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-sm border border-dashed border-input" aria-hidden />
        Just you
      </span>
    </p>
  );
}

function Selected({
  orgId,
  item,
  href,
  onTakeNotes,
}: {
  orgId: string;
  item: WeekItem;
  href: string | null;
  onTakeNotes: (record: boolean) => void;
}) {
  const date = item.start.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const event = item.event as (CalendarEvent & { conferenceUrl?: string | null }) | null;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {date}, {clock(item.start)} to {clock(item.end)}
      </p>
      <h3 className="text-base font-semibold leading-snug">{item.title}</h3>
      {event && event.attendees.length > 0 ? <p className="text-sm text-muted-foreground">{attendeeSummary(event)}</p> : null}
      <p className={cn("text-sm font-medium", item.status === "needs-notes" || item.status === "recording" ? "text-destructive-strong" : "text-muted-foreground")}>
        {statusLine(item)}
      </p>
      <div className="flex flex-wrap gap-2 pt-1">
        {href ? (
          <Button asChild size="sm">
            <Link href={href}>{item.status === "needs-notes" ? "Write the notes" : "Open the page"}</Link>
          </Button>
        ) : event ? (
          <>
            <Button size="sm" onClick={() => onTakeNotes(false)}>
              Take notes
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onTakeNotes(true)}>
              <span className="h-2 w-2 rounded-full bg-destructive" aria-hidden />
              Take notes and record
            </Button>
          </>
        ) : null}
        {event && !item.meeting ? <EventSettings orgId={orgId} event={event} /> : null}
        {event?.conferenceUrl ? (
          <Button asChild size="sm" variant="quiet">
            <a href={event.conferenceUrl} target="_blank" rel="noreferrer">
              <Video aria-hidden />
              Join
            </a>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const GENERAL = "builtin:general";

/**
 * KG-25: this event's own choices — record it on its own or not, and its
 * notes template — over the member's settings.
 */
function EventSettings({ orgId, event }: { orgId: string; event: CalendarEvent }) {
  const prefs = useMeetingPrefs(orgId, [event.key]);
  const templates = useMeetingTemplates(orgId);
  const setEvent = useSetEventPrefs(orgId);
  const own = prefs.data?.events.find((e) => e.eventKey === event.key) ?? null;
  const records = shouldRecord(event, prefs.data?.prefs, own);
  const templateId = own?.templateId ?? prefs.data?.prefs.defaultTemplateId ?? GENERAL;
  const save = (patch: { autoRecord?: boolean | null; templateId?: string | null }) =>
    setEvent.mutate({
      eventKey: event.key,
      prefs: {
        autoRecord: patch.autoRecord !== undefined ? patch.autoRecord : (own?.autoRecord ?? null),
        templateId: patch.templateId !== undefined ? patch.templateId : (own?.templateId ?? null),
      },
    });
  if (prefs.isLoading) return null;
  return (
    <div className="w-full space-y-2 border-y py-3">
      <label className="flex items-center justify-between gap-3 text-sm">
        Record automatically
        <input
          type="checkbox"
          role="switch"
          checked={records}
          onChange={(e) => save({ autoRecord: e.target.checked })}
          className="h-4 w-4 accent-primary"
        />
      </label>
      <label className="flex items-center justify-between gap-3 text-sm">
        Notes template
        <select
          value={templateId}
          onChange={(e) => save({ templateId: e.target.value === GENERAL ? null : e.target.value })}
          className="h-7 max-w-[160px] rounded-sm border border-input bg-transparent px-1.5 text-sm"
        >
          {(templates.data ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
