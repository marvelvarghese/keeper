"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Video, X } from "lucide-react";
import type { CalendarEvent } from "@saas/contracts/calendar";
import { SidePanel, useBeside, useSidePanel } from "@/components/app/beside";
import { useFrame } from "@/components/app/frame-context";
import { usePhone } from "@/components/phone/use-phone";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { attendeeSummary, CALENDAR_NAMES, problemMessage } from "@/lib/calendar";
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
  type WeekItem, shownSelection, foldLanes, type MoreChip } from "@/lib/meetings-week";
import { pagePath } from "@/lib/routes";
import { AllMeetings } from "./all-meetings";
import { AskMeetings } from "./ask-meetings";
import { ImportTranscript } from "./import-transcript";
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
 * workspace's meetings. A block that has a meeting page opens it beside the
 * week (KL-5); an event without one is shown there, with Take notes. A phone
 * has the chosen one under the week. Over the week, the recorded meetings still
 * waiting for notes; under it, every meeting (KG-32).
 */
export function MeetingsScreen() {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const now = useNow();
  const aiChat = useMeetingPrefs(orgId).data?.workspace?.aiChat;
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
  const days = weekDays(monday);
  const isThisWeek = monday.getTime() === thisWeek.getTime();
  const todayIndex = isThisWeek ? (now.getDay() + 6) % 7 : -1;
  // KP-18: with nothing chosen, the meeting on now or next today.
  // KP-23: a choice from another week does not leave the column empty.
  // KL-5: on a wide screen nothing is chosen by itself: what is chosen is what is beside.
  const phone = usePhone();
  const beside = useBeside();
  const openPageId = beside.shown?.kind === "page" ? beside.shown.at.pageId : null;
  const shownKey = phone
    ? shownSelection(selectedKey, items, todayIndex, now)
    : (items.find((i) => i.meeting && i.meeting.pageId === openPageId)?.key ?? selectedKey);
  const selected = items.find((i) => i.key === shownKey) ?? null;
  const choose = (key: string) => {
    const pageId = items.find((i) => i.key === key)?.meeting?.pageId;
    if (!phone && pageId) {
      setSelectedKey(null);
      beside.openPage(pageId);
    } else setSelectedKey(key);
  };
  const event = items.find((i) => i.key === selectedKey && !i.meeting) ?? null;
  const closeEvent = React.useCallback(() => setSelectedKey(null), []);
  const eventSlot = useSidePanel(!phone && event !== null, closeEvent);
  // KP-18: blocks that overlap, as drawn, sit side by side.
  // KP-20: at most three lanes; a crowded run folds the rest into "+N more".
  const { lanes, hidden, more } = React.useMemo(() => {
    const lanes = new Map<string, { col: number; cols: number }>();
    const hidden = new Set<string>();
    const more: MoreChip[][] = [];
    for (let d = 0; d < 5; d++) {
      const day = foldLanes(items.filter((i) => i.day === d), BLOCK_MIN_PCT, MAX_LANES);
      day.lanes.forEach((v, k) => lanes.set(k, v));
      day.hidden.forEach((k) => hidden.add(k));
      more[d] = day.more;
    }
    return { lanes, hidden, more };
  }, [items]);
  const now_ = nowPct(now);
  const loading = meetings.isLoading || (active && events.isLoading);
  const available = accounts.data?.available ?? [];
  const problems = events.data?.problems ?? [];

  return (
    // KG-32: on a phone the chosen meeting stays right under the week, before the list.
    <div className="flex min-h-full flex-col">
    <SidePanel slot={eventSlot}>
      {event ? (
        <EventPanel onClose={closeEvent}>
          <Selected orgId={orgId} item={event} href={null} onTakeNotes={(record) => event.event && void takeNotes(event.event as CalendarEvent, record ? { record } : {})} />
        </EventPanel>
      ) : null}
    </SidePanel>
    <div className="min-w-0 px-6 pb-10 pt-8 md:px-10 md:pt-11">
      <header className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="mr-auto min-w-0">
          <p className="text-base text-muted-foreground" aria-live="polite">
            {weekLabel(monday)}
          </p>
          <h1 className="text-[38px] font-bold leading-[1.04] tracking-[-0.025em] sm:text-[50px]">Meetings</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" className={WEEK_BUTTON + " w-10 px-0"} aria-label="Previous week" onClick={() => setMonday(shiftWeek(monday, -1))}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button variant="secondary" className={WEEK_BUTTON} disabled={isThisWeek} onClick={() => setMonday(thisWeek)}>
            This week
          </Button>
          <Button variant="secondary" className={WEEK_BUTTON + " w-10 px-0"} aria-label="Next week" onClick={() => setMonday(shiftWeek(monday, 1))}>
            <ChevronRight aria-hidden />
          </Button>
          <Button variant="secondary" className="ml-2 h-10 rounded-full border-[1.5px] px-4 font-semibold max-md:hidden" onClick={() => void createMeeting()}>
            <span className="h-[9px] w-[9px] rounded-full bg-destructive-strong" aria-hidden />
            Record now
          </Button>
          <ImportTranscript orgId={orgId} slug={workspace.slug} className={WEEK_BUTTON} />
        </div>
      </header>

      {aiChat === false ? null : <AskMeetings />}

      <div className="mt-4 flex flex-wrap items-center gap-2 empty:hidden">
        {!accounts.isLoading && !active && available.length > 0 ? (
          <span className="ml-auto flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            Connect your calendar to see your week here.
            {available.map((p) => (
              <Button key={p} size="sm" variant="secondary" loading={connecting} onClick={() => void connect(p)}>
                Connect {CALENDAR_NAMES[p]}
              </Button>
            ))}
          </span>
        ) : problems.length > 0 ? (
          problems.map((p) => (
            <span key={p.provider} className="ml-auto flex items-center gap-2 text-sm">
              {problemMessage(p)}
              {p.reason === "reconnect" ? (
                <Button size="sm" variant="secondary" loading={connecting} onClick={() => void connect(p.provider)}>
                  Reconnect
                </Button>
              ) : null}
            </span>
          ))
        ) : null}
      </div>

      {waiting.length > 0 ? (
        <section
          className="mt-6 flex flex-wrap items-center gap-x-7 gap-y-3 rounded-[18px] bg-sidebar px-[22px] py-[18px]"
          aria-labelledby="waiting-heading"
        >
          <h2 id="waiting-heading" className="min-w-[200px] flex-1 text-[19px] font-bold leading-tight">
            <span className="ink-mark px-1 py-px">{waitingLabel(waiting.length)}</span>
          </h2>
          <ul className="flex min-w-0 flex-[3_1_420px] flex-wrap gap-2.5">
            {waiting.map((m) => (
              <li key={m.id} className="min-w-0 flex-[1_1_200px]">
                <Link
                  href={pagePath(workspace.slug, m.pageId)}
                  onClick={(e) => {
                    if (phone || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    beside.openPage(m.pageId);
                  }}
                  className="flex items-center gap-3 rounded-xl bg-background px-3.5 py-2 shadow-[inset_0_0_0_1px_var(--sidebar-edge)] hover:shadow-[inset_0_0_0_1px_var(--input)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold">{m.title || "Untitled meeting"}</span>
                    <span className="block text-[13px] text-muted-foreground">
                      {DAY_NAMES[(new Date(m.startedAt ?? m.createdAt).getDay() + 6) % 7] ?? ""} {clock(new Date(m.startedAt ?? m.createdAt))}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm font-bold text-[var(--ink-violet)]">Write the notes</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="mt-6">
        <div className="min-w-0">
          <Legend />
          <div className="overflow-x-auto">
            <div className="mt-2.5 grid min-w-[640px] grid-cols-[50px_repeat(5,minmax(0,1fr))]">
              <div />
              {days.map((d, i) => (
                <div
                  key={i}
                  className={cn(
                    "flex h-12 items-center gap-2 border-l px-2.5 text-[15px] font-semibold text-muted-foreground",
                    i === todayIndex && "bg-[var(--ink-wash)] font-bold text-foreground",
                  )}
                >
                  {DAY_NAMES[i]}
                  {i === todayIndex ? (
                    <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-[var(--ink-violet)] px-1 font-bold text-background">
                      {d.getDate()}
                    </span>
                  ) : (
                    <span className="font-bold text-foreground">{d.getDate()}</span>
                  )}
                </div>
              ))}
              <div className="relative h-[520px]">
                {HOURS.slice(1).map((h, i) => (
                  <span
                    key={h}
                    className="absolute right-2 -translate-y-1/2 text-[13px] tabular-nums text-muted-foreground"
                    style={{ top: `${((i + 1) / HOURS.length) * 100}%` }}
                  >
                    {String(h).padStart(2, "0")}:00
                  </span>
                ))}
              </div>
              {days.map((_, day) => (
                <div
                  key={day}
                  className={cn("relative h-[520px] border-l", day === todayIndex && "bg-[var(--ink-wash)]")}
                  style={{
                    backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent calc(${100 / HOURS.length}% - 1px), var(--border) calc(${100 / HOURS.length}% - 1px), var(--border) ${100 / HOURS.length}%)`,
                  }}
                >
                  {loading ? (
                    <Skeleton className="absolute inset-x-1 top-[10%] h-12" />
                  ) : (
                    items
                      .filter((item) => item.day === day && !hidden.has(item.key))
                      .map((item) => (
                        <Block key={item.key} item={item} lane={lanes.get(item.key)} selected={item.key === shownKey} onSelect={() => choose(item.key)} />
                      ))
                  )}
                  {!loading
                    ? (more[day] ?? []).map((chip) => (
                        <button
                          key={chip.firstKey}
                          type="button"
                          onClick={() => choose(chip.firstKey)}
                          aria-label={`${chip.count} more meetings`}
                          className="absolute flex min-h-[38px] items-center justify-center rounded-[9px] bg-secondary text-[13px] font-bold text-foreground hover:bg-[var(--sidebar-hover)]"
                          style={{
                            top: `${chip.topPct}%`,
                            left: `calc(${((MAX_LANES - 1) / MAX_LANES) * 100}% + 4px)`,
                            width: `calc(${100 / MAX_LANES}% - 8px)`,
                          }}
                        >
                          +{chip.count}
                        </button>
                      ))
                    : null}
                  {day === todayIndex && now_ !== null ? (
                    <span aria-hidden className="pointer-events-none absolute inset-x-0 h-[1.5px] bg-destructive-strong" style={{ top: `${now_}%` }}>
                      <span className="absolute -left-1 -top-[3px] h-2 w-2 rounded-full bg-destructive-strong" />
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>

        </div>

      </div>
    </div>
        {phone ? (
        <aside className="mx-6 mb-10 shrink-0 rounded-[18px] border bg-[var(--ink-wash)] px-6 py-6" aria-label="Selected meeting">
          {selected ? (
            <Selected
              orgId={orgId}
              item={selected}
              href={selected.meeting ? pagePath(workspace.slug, selected.meeting.pageId) : null}
              onTakeNotes={(record) => selected.event && void takeNotes(selected.event as CalendarEvent, record ? { record } : {})}
            />
          ) : (
            <p className="text-[15px] text-muted-foreground">Choose a meeting in the week to see it here.</p>
          )}
        </aside>
        ) : null}
        <div className="min-w-0 px-6 pb-24 md:px-10">
          <AllMeetings />
        </div>
    </div>
  );
}

// The canvas's three states: a soft ink fill once it has notes, the
// highlighter while a recording waits for them, white with an edge for what
// is coming up. Red only while it records.
const BLOCK: Record<WeekItem["status"], string> = {
  notes: "bg-[var(--ink-tint)] text-[var(--ink-tint-ink)]",
  "needs-notes": "bg-[var(--ink-mark)] text-foreground",
  transcribing: "bg-[var(--ink-mark)] text-foreground",
  recording: "bg-destructive/15 text-destructive-strong",
  upcoming: "bg-background text-foreground shadow-[inset_0_0_0_1.5px_var(--ink-tint-edge)]",
  personal: "border border-dashed border-input text-muted-foreground",
};

/** A block is drawn at least 38px tall in the 520px day: two lines. */
const BLOCK_MIN_PCT = (40 / 520) * 100;
/** KP-20: the most lanes a crowded hour shows; the rest fold into "+N more". */
const MAX_LANES = 3;

const WEEK_BUTTON = "h-10 rounded-[10px] border-0 bg-selected px-3.5 font-semibold hover:bg-[var(--sidebar-hover)]";

function waitingLabel(n: number): string {
  const words = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  const count = n < words.length ? words[n] : String(n);
  return n === 1 ? "One recording is waiting for notes" : `${count} recordings are waiting for notes`;
}

function Block({ item, lane, selected, onSelect }: { item: WeekItem; lane: { col: number; cols: number } | undefined; selected: boolean; onSelect: () => void }) {
  const cols = lane?.cols ?? 1;
  const col = lane?.col ?? 0;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      title={`${item.title}, ${clock(item.start)} to ${clock(item.end)}`}
      className={cn(
        "absolute flex min-h-[38px] flex-col overflow-hidden rounded-[9px] px-2 py-1 text-left text-[13px] font-semibold leading-tight transition-[filter] hover:brightness-[0.97]",
        selected ? "bg-primary text-primary-foreground shadow-[0_0_0_2px_rgb(var(--background)),0_0_0_4px_rgb(var(--primary))]" : BLOCK[item.status],
      )}
      style={{
        top: `${item.topPct}%`,
        height: `calc(${item.heightPct}% - 2px)`,
        left: `calc(${(col / cols) * 100}% + 4px)`,
        width: `calc(${100 / cols}% - 8px)`,
      }}
    >
      <span className="truncate">{item.title}</span>
      <span className="truncate text-xs font-medium opacity-80">{item.status === "needs-notes" ? "Needs notes" : clock(item.start)}</span>
    </button>
  );
}

/** An event without a page yet, in the second card (KL-5). */
function EventPanel({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-menu-over]')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside aria-label="Selected meeting" className="flex flex-col">
      <div className="flex h-11 shrink-0 items-center justify-end px-3">
        <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10 touch:w-10">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-8 pt-2">{children}</div>
    </aside>
  );
}

function Legend() {
  return (
    <p className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-muted-foreground">
      <span className="flex items-center gap-[7px]">
        <span className="h-3.5 w-3.5 rounded bg-[var(--ink-tint)] shadow-[inset_0_0_0_1px_var(--ink-tint-edge)]" aria-hidden />
        Has notes
      </span>
      <span className="flex items-center gap-[7px]">
        <span className="h-3.5 w-3.5 rounded bg-[var(--ink-mark)]" aria-hidden />
        Recorded, needs notes
      </span>
      <span className="flex items-center gap-[7px]">
        <span className="h-3.5 w-3.5 rounded bg-background shadow-[inset_0_0_0_1.5px_var(--ink-tint-edge)]" aria-hidden />
        Coming up
      </span>
      <span className="flex items-center gap-[7px]">
        <span className="h-3.5 w-3.5 rounded border border-dashed border-input" aria-hidden />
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
    <div className="flex flex-col gap-5">
      <div className="space-y-1.5">
        <p className="text-sm text-muted-foreground">
          {date}, {clock(item.start)} to {clock(item.end)}
        </p>
        <h3 className="break-words text-[26px] font-bold leading-[1.12] tracking-[-0.02em]">{item.title}</h3>
        {event && event.attendees.length > 0 ? <p className="text-[15px] text-muted-foreground">{attendeeSummary(event)}</p> : null}
        <p
          className={cn(
            "pt-0.5 text-sm font-semibold",
            item.status === "recording" ? "text-destructive-strong" : item.status === "needs-notes" ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {item.status === "needs-notes" ? <span className="ink-mark px-1 py-px">{statusLine(item)}</span> : statusLine(item)}
        </p>
      </div>
      <div className="flex flex-col gap-2.5">
        {href ? (
          <Button asChild className={PILL}>
            <Link href={href}>{item.status === "needs-notes" ? "Write the notes" : "Open the page"}</Link>
          </Button>
        ) : event ? (
          <>
            <Button className={PILL} onClick={() => onTakeNotes(false)}>
              Open the notepad
            </Button>
            <Button variant="secondary" className={PILL + " border-[1.5px] border-[var(--sidebar-edge)] font-semibold"} onClick={() => onTakeNotes(true)}>
              <span className="h-[9px] w-[9px] rounded-full bg-destructive-strong" aria-hidden />
              Take notes and record
            </Button>
          </>
        ) : null}
        {event && !item.meeting ? <EventSettings orgId={orgId} event={event} /> : null}
        {event?.conferenceUrl ? (
          <Button asChild variant="quiet" className="h-10 self-start font-semibold">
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

const PILL = "h-[46px] w-full rounded-full text-[15px] font-bold";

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
    <div className="w-full space-y-3.5 border-t pt-5">
      <h4 className="text-base font-bold">For this meeting only</h4>
      <label className="flex items-center justify-between gap-3 text-[15px]">
        Record when it starts
        <input
          type="checkbox"
          role="switch"
          checked={records}
          onChange={(e) => save({ autoRecord: e.target.checked })}
          className="ink-switch"
        />
      </label>
      <label className="flex items-center justify-between gap-3 text-[15px]">
        Notes template
        <select
          value={templateId}
          onChange={(e) => save({ templateId: e.target.value === GENERAL ? null : e.target.value })}
          className="h-10 max-w-[170px] rounded-[10px] border-[1.5px] border-input bg-background px-2 text-[15px]"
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
