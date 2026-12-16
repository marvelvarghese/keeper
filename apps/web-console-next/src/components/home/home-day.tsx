"use client";

import * as React from "react";
import Link from "next/link";
import type { CalendarEvent } from "@saas/contracts/calendar";
import type { DayBriefPart, DayResponse } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { hasActiveCalendar, useCalendarAccounts, useDayEvents, useTakeNotes } from "@/components/meetings/use-calendar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { changesLabel, clockOf, newSentences, statusLine } from "@/lib/day";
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
  const day = useDay(orgId, now, events.data?.events, ready);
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

  if (day.isError) return null;
  const data: DayResponse | undefined = day.data;
  const nextEvent = data?.next ? (events.data?.events ?? []).find((e) => e.key === data.next!.key) : undefined;

  const briefOff = data?.enabled === false;
  if (briefOff && !data?.next) return null;
  const last = data?.next?.lastTime;

  return (
    <section className="mt-10" aria-labelledby="day-heading" aria-live="polite">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="day-heading" className={HOME_HEADING}>
          Today
        </h2>
        {!briefOff && data?.brief ? (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={cn("h-1.5 w-1.5 rounded-full", statusLine(data.brief.writtenAt, now) === "Updated just now" ? "bg-destructive" : "bg-[#448361]")}
              aria-hidden
            />
            {statusLine(data.brief.writtenAt, now)}
          </span>
        ) : null}
        {!briefOff && data && data.changes.length > 0 ? (
          <Button size="sm" variant="quiet" className="ml-auto h-6 px-1.5 text-xs" aria-expanded={showChanges} onClick={() => setShowChanges((v) => !v)}>
            {showChanges ? "Hide changes" : changesLabel(data.changes.length)}
          </Button>
        ) : null}
      </div>
      {briefOff ? null : !data ? (
        <div className="space-y-2" aria-busy>
          <Skeleton className="h-4 w-[90%]" />
          <Skeleton className="h-4 w-[70%]" />
        </div>
      ) : (
        <p className="text-[17px] leading-relaxed">
          {data.brief?.sentences.map((parts, i) => (
            <React.Fragment key={i}>
              <span
                className={cn(
                  "rounded-[2px] transition-[background-color,box-shadow] duration-1000",
                  marked.has(i) && "bg-[rgba(234,179,8,0.22)] shadow-[0_0_0_3px_rgba(234,179,8,0.22)]",
                )}
              >
                {parts.map((part, j) =>
                  "pageId" in part ? (
                    <Link
                      key={j}
                      href={pagePath(workspace.slug, part.pageId)}
                      className="underline decoration-[rgba(55,53,47,0.25)] underline-offset-[3px] hover:decoration-foreground"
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
      {!briefOff && showChanges && data ? (
        <ol aria-label="What changed today" className="mt-3 space-y-1 border-t pt-3 text-sm text-muted-foreground">
          {data.changes.map((c, i) => (
            <li key={i} className="flex gap-3">
              <span className="w-10 shrink-0 tabular-nums">{clockOf(c.at)}</span>
              <span>{c.text}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {data?.next ? (
        <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2", briefOff ? "" : "mt-4 border-t pt-4")}>
          <span className="text-base font-semibold tabular-nums">{clockOf(data.next.startsAt)}</span>
          <span className="min-w-0 flex-1 basis-56">
            <span className="block truncate font-medium">{data.next.title}</span>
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
            <Button size="sm" onClick={() => void takeNotes(nextEvent as CalendarEvent)}>
              Open the notepad
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
