"use client";

// KE-6: before a meeting, what the member's own notes say: who is coming, the
// last time, the tasks still open with them, and up to three points, each with
// the page it is from. Nothing is shown for what is not known.
//
// KE-9: first what was left open: what the member said they would do, what the
// others did, questions, and a page that is not finished. Between colleagues it
// comes by itself when there is any of it. A meeting made by hand has no
// invite and is known by its title.

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import type { BriefLine, MeetingBriefResponse } from "@saas/contracts/knowledge";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { hasOthers, inviteSignature, linkedDay, namedByHand } from "@/lib/knowledge";
import { dueLabel } from "@/lib/my-tasks";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/** Points take a few seconds to write; after this many looks the rest stands without them. */
const LOOKS_MAX = 10;
const LINK = "underline decoration-input underline-offset-[3px] hover:decoration-foreground";

/** What the brief is asked about: an invite, or the title of a meeting made by hand. */
export type BriefAbout = MeetingCalendarEvent | { title: string };
const isInvite = (about: BriefAbout): about is MeetingCalendarEvent => "eventId" in about;

const SETTLE_MS = 800;

/** The value, once it has not changed for a moment; the first one at once. */
function useSettled(value: string): string {
  const [settled, setSettled] = React.useState(value);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [value]);
  return settled;
}

export function useMeetingBrief(about: BriefAbout | null, pageId?: string, ask = false) {
  const { workspace, user } = useFrame();
  const { client } = useSession();
  const invite = about && isInvite(about) ? about : null;
  // A title being typed is asked about once it stands.
  const title = useSettled(about && !invite ? about.title.trim() : "");
  return useQuery<MeetingBriefResponse>({
    queryKey: qk.meetingBrief(workspace.id, invite ? `${invite.provider}:${invite.eventId}` : (pageId ?? ""), invite ? inviteSignature(invite) : title, ask),
    queryFn: () =>
      client.meetings.brief(workspace.id, {
        ...(invite ? { event: invite } : { title }),
        ...(user?.displayName ? { names: [user.displayName] } : {}),
        ...(pageId ? { pageId } : {}),
        ...(ask ? { ask } : {}),
      }),
    enabled: invite ? hasOthers(invite, user?.email) : namedByHand(title),
    staleTime: 60_000,
    retry: 1,
    refetchInterval: (query) => (query.state.data?.brief?.writing && query.state.dataUpdateCount < LOOKS_MAX ? 3_000 : false),
  });
}

export function MeetingBrief({ about, pageId, className }: { about: BriefAbout; pageId?: string; className?: string }) {
  const { workspace } = useFrame();
  const [ask, setAsk] = React.useState(false);
  const q = useMeetingBrief(about, pageId, ask);
  if (!q.data) return null;
  const { brief } = q.data;
  // Between colleagues with nothing open, only when asked, and on the meeting's own page.
  if (!brief) {
    return pageId && isInvite(about) ? (
      <div className={className}>
        <Button size="sm" variant="secondary" loading={q.isFetching} onClick={() => setAsk(true)}>
          Remind me of last time
        </Button>
      </div>
    ) : null;
  }
  const now = new Date();
  const to = (id: string) => pagePath(workspace.slug, id);
  // An answer from before KE-9, in the minutes of a deploy, has none of the first four.
  const { people, promised = [], waiting = [], questions = [], unfinished = [], lastTime, tasks, points } = brief;
  if (people.length === 0 && !lastTime && unfinished.length === 0) return null;
  const open = (label: string, lines: readonly BriefLine[]) =>
    lines.length > 0 ? (
      <Line label={label}>
        <ul className="space-y-0.5">
          {lines.map((l) => (
            <li key={`${l.pageId} ${l.text}`} className="[overflow-wrap:anywhere]">
              <Link href={to(l.pageId)} className={LINK}>
                {l.text}
              </Link>
              {/* Older than last time: when it was said. */}
              {l.pageId !== lastTime?.pageId ? (
                <time dateTime={l.at} className="text-muted-foreground">
                  {" "}
                  {linkedDay(l.at, now)}
                </time>
              ) : null}
            </li>
          ))}
        </ul>
      </Line>
    ) : null;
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
        {open("Yours to do", promised)}
        {open("Theirs to do", waiting)}
        {open("Left open", questions)}
        {unfinished.length > 0 ? (
          <Line label="Unfinished">
            <ul className="space-y-0.5">
              {unfinished.map((p) => (
                <li key={p.pageId} className="[overflow-wrap:anywhere]">
                  <Link href={to(p.pageId)} className={LINK}>
                    {p.title || "Untitled"}
                  </Link>{" "}
                  <span className="text-muted-foreground">{p.why}</span>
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
          <Line label="Tasks">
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
