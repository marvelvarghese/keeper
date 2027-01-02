"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { CalendarEvent } from "@saas/contracts/calendar";
import type { DayBriefPart, DayResponse } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { hasActiveCalendar, useCalendarAccounts, useComingMeeting, useDayEvents, useTakeNotes } from "@/components/meetings/use-calendar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MeetingBrief, useMeetingBrief } from "@/components/meetings/meeting-brief";
import { meetingCalendarEvent, problemMessage } from "@/lib/calendar";
import { cn } from "@/lib/cn";
import { changesLabel, clockOf, comingDay, newSentences, othersLine, statusLine } from "@/lib/day";
import { hasOpen } from "@/lib/knowledge";
import { pagePath } from "@/lib/routes";
import { HOME_HEADING } from "./home-view";
import { useDay } from "./use-day";

function sentenceText(parts: readonly DayBriefPart[]): string {
  return parts.map((p) => p.text).join("");
}

/**
 * Home → Today (KG-28, simplified in KP-10): a few sentences about the
 * member's day, current the moment something it rests on changes, with what
 * changed; and the next meeting on one line, with the first thing decided
 * last time. The brief is left out when the member turned it off in Settings.
 */
export function HomeDay({ now }: { now: Date }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const accounts = useCalendarAccounts(orgId);
  const active = hasActiveCalendar(accounts.data);
  const events = useDayEvents(orgId, now, active);
  // Without a calendar the day is still asked for (to-dos, yesterday); with
  // one, once its events are in, so the first brief is written from them.
  const ready = !accounts.isLoading && (!active || !events.isLoading);
  // A calendar that could not be read is not an empty day.
  const problems = events.data?.problems ?? [];
  const unread = active && (problems.length > 0 || (events.isError && !events.data));
  const day = useDay(orgId, now, events.data?.events, unread, ready);
  const takeNotes = useTakeNotes(orgId, workspace.slug);
  const [showChanges, setShowChanges] = React.useState(false);

  // Mark the sentences that changed since the last answer, for a moment.
  const sentences = React.useMemo(() => (day.data?.brief?.sentences ?? []).map(sentenceText), [day.data]);
  const previous = React.useRef<string[] | null>(null);
  const [marked, setMarked] = React.useState<Set<number>>(new Set());
  React.useEffect(() => {
    if (sentences.length === 0) return;
    const fresh = newSentences(previous.current, sentences);
    previous.current = sentences;
    // A newer answer replaces the marks; the timer below always clears them.
    setMarked(fresh);
    if (fresh.size === 0) return;
    const timer = window.setTimeout(() => setMarked(new Set()), 2600);
    return () => {
      window.clearTimeout(timer);
      setMarked(new Set());
    };
  }, [sentences]);

  const data: DayResponse | undefined = day.data;
  const nextEvent = data?.next ? (events.data?.events ?? []).find((e) => e.key === data.next!.key) : undefined;
  const briefOff = data?.enabled === false;
  // KE-6: with someone from outside, the brief under the next meeting says what happened last time.
  const invite = nextEvent && !briefOff ? meetingCalendarEvent(nextEvent) : null;
  const before = useMeetingBrief(invite);
  // KE-9: with none left today, the next one in the days after, when something was left open for it.
  const coming = useComingMeeting(orgId, now, active && !briefOff && data !== undefined && !data.next);
  const comingInvite = React.useMemo(() => (coming ? meetingCalendarEvent(coming) : null), [coming]);
  const comingBrief = useMeetingBrief(comingInvite);
  if (day.isError) return null;

  if (briefOff && !data?.next) return null;
  const last = before.data?.brief?.lastTime ? null : data?.next?.lastTime;

  return (
    <section className="home-day mt-11" aria-labelledby="day-heading" aria-live="polite">
      <h2 id="day-heading" className={cn(HOME_HEADING, "mb-3.5 max-md:sr-only")}>
        Today
      </h2>
      {briefOff ? null : !data ? (
        <div className="space-y-2" aria-busy>
          <Skeleton className="h-5 w-[90%]" />
          <Skeleton className="h-5 w-[70%]" />
        </div>
      ) : (
        <p className="home-lede text-[17px] leading-[1.5] [text-wrap:pretty] md:text-[19px] md:leading-[1.55]">
          {data.brief?.sentences.map((parts, i) => (
            <React.Fragment key={i}>
              <span
                className={cn(
                  "rounded-[4px] transition-[background-color] duration-1000 [box-decoration-break:clone] [-webkit-box-decoration-break:clone]",
                  // The highlighter's own padding is drawn as a shadow, so the line does not move when it comes or goes.
                  marked.has(i) && "bg-[var(--ink-mark)] font-medium shadow-[0_0_0_3px_var(--ink-mark)]",
                )}
              >
                {parts.map((part, j) =>
                  "pageId" in part ? (
                    <Link
                      key={j}
                      href={pagePath(workspace.slug, part.pageId)}
                      className="underline decoration-input underline-offset-[3px] hover:decoration-foreground"
                    >
                      {part.text}
                    </Link>
                  ) : (
                    <React.Fragment key={j}>{part.text}</React.Fragment>
                  ),
                )}
              </span>{" "}
            </React.Fragment>
          ))}
        </p>
      )}
      {problems.map((p) => (
        <p key={p.provider} className="mt-3 text-sm text-muted-foreground">
          {problemMessage(p)}
          {p.reason === "reconnect" ? " Reconnect it in Settings." : ""}
        </p>
      ))}
      {!briefOff && data?.brief ? (
        // KP-17: the canvas's line under the brief: what the highlighter means,
        // when the brief was written, and what it read.
        <p className="home-day-line mt-3.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          {marked.size > 0 ? (
            <>
              <span
                className="h-[11px] w-5 shrink-0 rounded-[3px] max-md:hidden bg-[var(--ink-mark)] shadow-[inset_0_0_0_1px_var(--ink-mark-edge)]"
                aria-hidden
              />
              <span className="max-md:hidden">Highlighted is new since you last looked.</span>
            </>
          ) : null}
          {statusLine(data.brief.writtenAt, now) ? <span className="max-md:hidden">{statusLine(data.brief.writtenAt, now)}.</span> : null}
          {data.changes.length > 0 ? (
            <button
              type="button"
              className="font-semibold text-foreground underline decoration-input underline-offset-[3px] hover:decoration-foreground"
              aria-expanded={showChanges}
              onClick={() => setShowChanges((v) => !v)}
            >
              {showChanges ? "Hide changes" : changesLabel(data.changes.length)}
            </button>
          ) : null}
        </p>
      ) : null}
      {!briefOff && showChanges && data ? (
        <ol aria-label="What changed today" className="mt-4 space-y-1.5 border-t pt-4 text-[15px] text-muted-foreground">
          {data.changes.map((c, i) => (
            <li key={i} className="flex gap-3">
              <span className="w-10 shrink-0 tabular-nums">{clockOf(c.at)}</span>
              <span>{c.text}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {/* KZ-20: a phone has the next meeting as one card, which opens its notepad. */}
      {data?.next ? (
        <NextCard at={clockOf(data.next.startsAt)} title={data.next.title} sub={othersLine(nextEvent)} onOpen={nextEvent ? () => void takeNotes(nextEvent as CalendarEvent) : null} />
      ) : null}
      {data?.next ? (
        <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2.5 max-md:hidden", briefOff ? "" : "mt-5 border-t pt-4")}>
          <span className="text-[17px] font-bold tabular-nums">{clockOf(data.next.startsAt)}</span>
          <span className="min-w-0 flex-1 basis-56">
            <span className="block truncate text-[17px] font-semibold">{data.next.title}</span>
            {last && last.decisions.length > 0 ? (
              <span className="block truncate text-sm text-muted-foreground">
                Last time, in{" "}
                <Link href={pagePath(workspace.slug, last.pageId)} className="underline underline-offset-2 hover:text-foreground">
                  {last.title}
                </Link>
                : {last.decisions[0]}
              </span>
            ) : null}
          </span>
          {nextEvent ? (
            <Button className="h-11 rounded-full px-5 text-[15px] font-bold" onClick={() => void takeNotes(nextEvent as CalendarEvent)}>
              Open the notepad
            </Button>
          ) : null}
        </div>
      ) : null}
      {invite ? <MeetingBrief key={nextEvent!.key} about={invite} className="mt-3.5" /> : null}

      {coming && comingInvite && hasOpen(comingBrief.data?.brief) ? (
        <>
          <NextCard at={clockOf(coming.startsAt)} title={coming.title} sub={[comingDay(coming.startsAt, now), othersLine(coming)].filter(Boolean).join(", ")} onOpen={() => void takeNotes(coming)} />
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t pt-4 max-md:hidden">
            <span className="text-[17px] font-bold tabular-nums">
              {comingDay(coming.startsAt, now)}, {clockOf(coming.startsAt)}
            </span>
            <span className="min-w-0 flex-1 basis-56 truncate text-[17px] font-semibold">{coming.title}</span>
            <Button className="h-11 rounded-full px-5 text-[15px] font-bold" onClick={() => void takeNotes(coming)}>
              Open the notepad
            </Button>
          </div>
          <MeetingBrief key={coming.key} about={comingInvite} className="mt-3.5" />
        </>
      ) : null}
    </section>
  );
}

function NextCard({ at, title, sub, onOpen }: { at: string; title: string; sub: string | null; onOpen: (() => void) | null }) {
  const inside = (
    <>
      <b className="tabular-nums">{at}</b>
      <span>
        {title}
        {sub ? <small>{sub}</small> : null}
      </span>
      {onOpen ? <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden /> : null}
    </>
  );
  return onOpen ? (
    <button type="button" className="home-next md:hidden" onClick={onOpen}>
      {inside}
    </button>
  ) : (
    <div className="home-next md:hidden">{inside}</div>
  );
}
