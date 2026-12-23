"use client";

// KE-6: before a meeting, what the member's own notes say: who is coming, the
// last time, the tasks still open with them, and up to three points, each with
// the page it is from. Nothing is shown for what is not known.

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import type { MeetingBriefResponse } from "@saas/contracts/knowledge";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { hasOthers, inviteSignature, linkedDay } from "@/lib/knowledge";
import { dueLabel } from "@/lib/my-tasks";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/** Points take a few seconds to write; after this many looks the rest stands without them. */
const LOOKS_MAX = 10;
const LINK = "underline decoration-input underline-offset-[3px] hover:decoration-foreground";

export function useMeetingBrief(event: MeetingCalendarEvent | null, pageId?: string, ask = false) {
  const { workspace, user } = useFrame();
  const { client } = useSession();
  return useQuery<MeetingBriefResponse>({
    queryKey: qk.meetingBrief(workspace.id, event ? `${event.provider}:${event.eventId}` : "", event ? inviteSignature(event) : "", ask),
    queryFn: () => client.meetings.brief(workspace.id, { event: event!, ...(pageId ? { pageId } : {}), ...(ask ? { ask } : {}) }),
    enabled: event !== null && hasOthers(event, user?.email),
    staleTime: 60_000,
    retry: 1,
    refetchInterval: (query) => (query.state.data?.brief?.writing && query.state.dataUpdateCount < LOOKS_MAX ? 3_000 : false),
  });
}

export function MeetingBrief({ event, pageId, className }: { event: MeetingCalendarEvent; pageId?: string; className?: string }) {
  const { workspace } = useFrame();
  const [ask, setAsk] = React.useState(false);
  const q = useMeetingBrief(event, pageId, ask);
  if (!q.data) return null;
  const { brief } = q.data;
  // Between colleagues only when asked, and on the meeting's own page.
  if (!brief) {
    return pageId ? (
      <div className={className}>
        <Button size="sm" variant="secondary" loading={q.isFetching} onClick={() => setAsk(true)}>
          Remind me of last time
        </Button>
      </div>
    ) : null;
  }
  const now = new Date();
  const to = (id: string) => pagePath(workspace.slug, id);
  const { people, lastTime, tasks, points } = brief;
  if (people.length === 0 && !lastTime) return null;
  return (
    <section aria-label="Before the meeting" className={cn("text-[15px]", className)}>
      <dl className="space-y-2.5">
        {people.length > 0 ? (
          <Line label="With">
            <ul className="flex flex-wrap gap-x-4 gap-y-1">
              {people.map((p) => (
                <li key={p.email} className="min-w-0 [overflow-wrap:anywhere]">
                  {p.pageId ? (
                    <Link href={to(p.pageId)} className={LINK}>
                      {p.name ?? p.email}
                    </Link>
                  ) : (
                    (p.name ?? p.email)
                  )}
                  {p.company ? (
                    <span className="text-muted-foreground">
                      {" "}
                      {p.company.pageId ? (
                        <Link href={to(p.company.pageId)} className="hover:underline">
                          {p.company.name}
                        </Link>
                      ) : (
                        p.company.name
                      )}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </Line>
        ) : null}
        {lastTime ? (
          <Line label="Last time">
            <Link href={to(lastTime.pageId)} className={LINK}>
              {lastTime.title || "Untitled"}
            </Link>{" "}
            <time dateTime={lastTime.at} className="text-muted-foreground">
              {linkedDay(lastTime.at, now)}
            </time>
            {lastTime.decisions.length > 0 ? (
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {lastTime.decisions.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            ) : null}
          </Line>
        ) : null}
        {tasks.length > 0 ? (
          <Line label="Still open">
            <ul className="space-y-0.5">
              {tasks.map((t) => (
                <li key={t.pageId}>
                  <Link href={`${to(t.databaseId)}?peek=${t.pageId}`} className={LINK}>
                    {t.title || "Untitled"}
                  </Link>
                  {t.due ? <span className="text-muted-foreground"> {dueLabel({ start: t.due }, now)}</span> : null}
                </li>
              ))}
            </ul>
          </Line>
        ) : null}
        {points.length > 0 ? (
          <Line label="In your notes">
            <ul className="space-y-0.5">
              {points.map((p) => (
                <li key={p.text}>
                  {p.text}{" "}
                  <Link href={to(p.pageId)} className={cn(LINK, "text-muted-foreground")}>
                    {p.title || "Untitled"}
                  </Link>
                </li>
              ))}
            </ul>
          </Line>
        ) : null}
      </dl>
      {brief.writing ? (
        <p role="status" className="mt-2.5 text-sm text-muted-foreground">
          Reading your notes…
        </p>
      ) : null}
    </section>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="gap-x-4 sm:flex">
      <dt className="shrink-0 text-sm leading-[1.6] text-muted-foreground sm:w-24">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}
