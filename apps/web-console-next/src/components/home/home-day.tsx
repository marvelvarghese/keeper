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
import { useDay } from "./use-day";

function sentenceText(parts: readonly DayBriefPart[]): string {
  return parts.map((p) => p.text).join("");
}

/**
 * Home → Your day (KG-28): a few sentences about the member's day, current
 * the moment something it rests on changes, with what changed; then the next
 * meeting and what it decided last time; and yesterday in short. The brief is
 * left out when the member turned it off in Settings.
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

  return (
    <>
      {data?.enabled === false ? null : (
        <section className="mt-10" aria-labelledby="day-heading" aria-live="polite">
          <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 id="day-heading" className="text-xs font-medium text-muted-foreground">
              Your day
            </h2>
            {data?.brief ? (
              <span className="flex items-center gap-1.5 text-xs text-faint">
                <span
                  className={cn("h-1.5 w-1.5 rounded-full", statusLine(data.brief.writtenAt, now) === "Updated just now" ? "bg-destructive" : "bg-[#448361]")}
                  aria-hidden
                />
                {statusLine(data.brief.writtenAt, now)}
              </span>
            ) : null}
            {data && data.changes.length > 0 ? (
              <Button size="sm" variant="quiet" className="ml-auto h-6 px-1.5 text-xs" aria-expanded={showChanges} onClick={() => setShowChanges((v) => !v)}>
                {showChanges ? "Hide changes" : changesLabel(data.changes.length)}
              </Button>
            ) : null}
          </div>
          <div className="rounded-md bg-[rgba(55,53,47,0.05)] px-4 py-3.5">
            {!data ? (
              <div className="space-y-2" aria-busy>
                <Skeleton className="h-4 w-[90%]" />
                <Skeleton className="h-4 w-[70%]" />
              </div>
            ) : (
              <p className="text-base leading-relaxed">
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
            {showChanges && data ? (
              <ol aria-label="What changed today" className="mt-3 space-y-1 border-t pt-3 text-sm text-muted-foreground">
                {data.changes.map((c, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="w-10 shrink-0 tabular-nums text-faint">{clockOf(c.at)}</span>
                    <span>{c.text}</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        </section>
      )}

      {data?.next ? (
        <section className="mt-10" aria-labelledby="next-heading">
          <h2 id="next-heading" className="mb-2 text-xs font-medium text-muted-foreground">
            Up next
          </h2>
          <div className="space-y-2.5 rounded-lg border p-4">
            <div>
              <div className="text-base font-semibold">{data.next.title}</div>
              <div className="text-sm text-muted-foreground">at {clockOf(data.next.startsAt)}</div>
            </div>
            {data.next.lastTime && data.next.lastTime.decisions.length > 0 ? (
              <div>
                <h3 className="text-xs font-medium text-muted-foreground">
                  Decided last time, in{" "}
                  <Link href={pagePath(workspace.slug, data.next.lastTime.pageId)} className="underline underline-offset-2">
                    {data.next.lastTime.title}
                  </Link>
                </h3>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
                  {data.next.lastTime.decisions.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {nextEvent ? (
              <Button size="sm" onClick={() => void takeNotes(nextEvent as CalendarEvent)}>
                Open the notepad
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {data && data.yesterday.length > 0 ? (
        <section className="mt-10" aria-labelledby="yesterday-heading">
          <h2 id="yesterday-heading" className="mb-1 text-xs font-medium text-muted-foreground">
            Yesterday, in short
          </h2>
          <ul className="-mx-2">
            {data.yesterday.map((m) => (
              <li key={m.meetingId}>
                <Link href={pagePath(workspace.slug, m.pageId)} className="flex items-baseline gap-3 rounded-sm px-2 py-1.5 text-sm hover:bg-hover">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{m.title || "Untitled meeting"}</span>
                    {m.summary ? <span className="text-muted-foreground"> {m.summary}</span> : null}
                  </span>
                  {!m.hasNotes ? <span className="shrink-0 text-xs font-medium text-destructive-strong">Write the notes</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
