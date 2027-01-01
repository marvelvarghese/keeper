"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { CalendarDays, ChevronLeft, ChevronRight, FileText, Upload } from "lucide-react";
import type { CalendarEvent } from "@saas/contracts/calendar";
import { useFrame } from "@/components/app/frame-context";
import { MoreGlyph } from "@/components/phone/more-glyph";
import { LineTile, LineWords } from "@/components/phone/page-line";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { CALENDAR_NAMES, problemMessage } from "@/lib/calendar";
import { cn } from "@/lib/cn";
import { othersLine } from "@/lib/day";
import { clock, shiftWeek, startOfWeek, waitingForNotes, weekDays, weekItems, weekLabel, type WeekItem } from "@/lib/meetings-week";
import { pagePath } from "@/lib/routes";
import { AllMeetings } from "./all-meetings";
import { ImportTranscriptDialog } from "./import-transcript";
import { Selected, useNow } from "./meetings-screen";
import { useConnectCalendar, useTakeNotes } from "./use-calendar";
import { useWeekEvents, useWeekMeetings } from "./use-meetings-week";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAYS_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** A finger that goes this far along the days means another week. */
const SWIPE = 44;

/**
 * Meetings on a phone (keeper-phones KZ-21), as both apps have it: the week as
 * seven days, the chosen day's meetings, and the recorded ones that wait for
 * notes. Every meeting is under them, as on a wide screen.
 */
export function PhoneMeetings() {
  const { workspace, topbar } = useFrame();
  const orgId = workspace.id;
  const now = useNow();
  const thisWeek = startOfWeek(now);
  const today = (now.getDay() + 6) % 7;
  const [monday, setMonday] = React.useState(thisWeek);
  const [day, setDay] = React.useState(today);
  const [event, setEvent] = React.useState<WeekItem | null>(null);
  const [importing, setImporting] = React.useState(false);

  const meetings = useWeekMeetings(orgId, monday, 7);
  const { accounts, active, events } = useWeekEvents(orgId, monday, 7);
  const { connect, connecting } = useConnectCalendar(orgId);
  const takeNotes = useTakeNotes(orgId, workspace.slug);
  const items = React.useMemo(
    () => weekItems(monday, (events.data?.events ?? []) as CalendarEvent[], meetings.data?.meetings ?? [], 7),
    [monday, events.data, meetings.data],
  );
  const waiting = React.useMemo(() => waitingForNotes(meetings.data?.meetings ?? []), [meetings.data]);
  const isThisWeek = monday.getTime() === thisWeek.getTime();
  const shown = items.filter((i) => i.day === day);
  const loading = meetings.isLoading || (active && events.isLoading);
  const available = accounts.data?.available ?? [];
  const go = (weeks: number) => setMonday(shiftWeek(monday, weeks));

  return (
    <>
      {topbar.actions
        ? createPortal(
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="Weeks and more" className="head-button">
                <MoreGlyph />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => go(-1)}>
                  <ChevronLeft aria-hidden />
                  Previous week
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go(1)}>
                  <ChevronRight aria-hidden />
                  Next week
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={isThisWeek && day === today}
                  onSelect={() => {
                    setMonday(thisWeek);
                    setDay(today);
                  }}
                >
                  <CalendarDays aria-hidden />
                  Today
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setImporting(true)}>
                  <Upload aria-hidden />
                  Import transcript
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>,
            topbar.actions,
          )
        : null}
      <div className="phone-page">
      <h1 className="phone-title">Meetings</h1>
      <p className={cn(isThisWeek ? "sr-only" : "week-name")} aria-live="polite">
        {weekLabel(monday, 7)}
      </p>
      <Week days={weekDays(monday, 7)} today={isThisWeek ? today : -1} chosen={day} has={new Set(items.map((i) => i.day))} onChoose={setDay} onWeek={go} />

      {!accounts.isLoading && !active && available.length > 0 ? (
        <div className="week-note">
          <p>Connect your calendar to see your week here.</p>
          {available.map((p) => (
            <Button key={p} variant="secondary" className="sheet-button sheet-button-quiet" loading={connecting} onClick={() => void connect(p)}>
              Connect {CALENDAR_NAMES[p]}
            </Button>
          ))}
        </div>
      ) : null}
      {(events.data?.problems ?? []).map((p) => (
        <div key={p.provider} className="week-note">
          <p>{problemMessage(p)}</p>
          {p.reason === "reconnect" ? (
            <Button variant="secondary" className="sheet-button sheet-button-quiet" loading={connecting} onClick={() => void connect(p.provider)}>
              Reconnect
            </Button>
          ) : null}
        </div>
      ))}

      {loading ? (
        <div aria-busy className="space-y-5 py-4">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
        </div>
      ) : shown.length === 0 ? (
        <p className="phone-none">No meetings on this day.</p>
      ) : (
        <ul className="lines" aria-label={`Meetings on ${DAYS_LONG[day]}`}>
          {shown.map((item) => (
            <li key={item.key}>
              <Row item={item} href={item.meeting ? pagePath(workspace.slug, item.meeting.pageId) : null} onOpen={() => setEvent(item)} />
            </li>
          ))}
        </ul>
      )}

      {waiting.length > 0 ? (
        <section aria-labelledby="waiting-heading">
          <h2 id="waiting-heading" className="phone-group">
            Waiting for notes
          </h2>
          <ul className="lines">
            {waiting.map((m) => {
              const at = new Date(m.startedAt ?? m.createdAt);
              return (
                <li key={m.id}>
                  <Link href={pagePath(workspace.slug, m.pageId)} className="line-in">
                    <LineTile icon={null} meeting />
                    <LineWords title={m.title || "Untitled meeting"} sub={`${DAYS_LONG[(at.getDay() + 6) % 7]}, ${clock(at)}`} />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className="mt-7">
        <AllMeetings />
      </div>
      </div>

      <ImportTranscriptDialog orgId={orgId} slug={workspace.slug} open={importing} onOpenChange={setImporting} />
      <Dialog open={event !== null} onOpenChange={(open) => (open ? undefined : setEvent(null))}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle className="sr-only">{event?.title ?? "Meeting"}</DialogTitle>
          {event ? (
            <Selected orgId={orgId} item={event} href={null} onTakeNotes={(record) => event.event && void takeNotes(event.event as CalendarEvent, record ? { record } : {})} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The seven days. A finger along them goes to the next week or the last. */
function Week({ days, today, chosen, has, onChoose, onWeek }: { days: Date[]; today: number; chosen: number; has: ReadonlySet<number>; onChoose: (day: number) => void; onWeek: (by: 1 | -1) => void }) {
  const from = React.useRef<{ x: number; y: number } | null>(null);
  const swiped = React.useRef(false);
  return (
    <div
      className="week"
      data-no-pull
      role="group"
      aria-label="Day"
      onPointerDown={(e) => {
        swiped.current = false;
        from.current = e.pointerType === "mouse" ? null : { x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        const start = from.current;
        if (!start) return;
        const dx = e.clientX - start.x;
        if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(e.clientY - start.y)) return;
        from.current = null;
        swiped.current = true;
        onWeek(dx < 0 ? 1 : -1);
      }}
      onPointerUp={() => (from.current = null)}
      onPointerCancel={() => (from.current = null)}
      // The finger that went to another week is not a tap on the day it is let go over.
      onClickCapture={(e) => {
        if (swiped.current) e.stopPropagation();
        swiped.current = false;
      }}
    >
      {days.map((d, i) => (
        <button
          key={i}
          type="button"
          aria-pressed={i === chosen}
          aria-current={i === today ? "date" : undefined}
          aria-label={`${DAYS_LONG[i]} ${d.getDate()}${has.has(i) ? ", has meetings" : ""}`}
          onClick={() => onChoose(i)}
        >
          <small>{DAYS[i]}</small>
          <b>{d.getDate()}</b>
          <i data-on={has.has(i) ? "" : undefined} />
        </button>
      ))}
    </div>
  );
}

function Row({ item, href, onOpen }: { item: WeekItem; href: string | null; onOpen: () => void }) {
  const inside = (
    <>
      <span className="line-time">{clock(item.start)}</span>
      <LineWords title={item.title} sub={whoLine(item)} />
      <End item={item} />
    </>
  );
  return href ? (
    <Link href={href} className="line-in">
      {inside}
    </Link>
  ) : (
    <button type="button" onClick={onOpen} className="line-in">
      {inside}
    </button>
  );
}

function whoLine(item: WeekItem): string {
  const others = othersLine(item.event as CalendarEvent | undefined ?? undefined);
  const from = item.event && !item.meeting ? "from your calendar" : null;
  if (others) return from ? `${others}, ${from}` : others;
  return from ? "From your calendar" : `Until ${clock(item.end)}`;
}

/** What a day's meeting asks for, at the end of its row. */
function End({ item }: { item: WeekItem }) {
  switch (item.status) {
    case "needs-notes":
      return <em className="line-tag">Needs notes</em>;
    case "transcribing":
      return <em className="line-tag">Transcribing</em>;
    case "recording":
      return (
        <em className="line-live">
          <i aria-hidden />
          Recording
        </em>
      );
    case "notes":
      return (
        <span className="text-faint">
          <FileText className="h-[18px] w-[18px]" aria-hidden />
          <span className="sr-only">Has notes</span>
        </span>
      );
    case "upcoming":
      return <em className="line-next">Record</em>;
    default:
      return null;
  }
}
