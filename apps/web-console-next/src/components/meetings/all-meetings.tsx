"use client";

import * as React from "react";
import Link from "next/link";
import { AudioLines } from "lucide-react";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { SnippetText } from "@/components/app/snippet-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { ownerName } from "@/lib/library";
import { readMeetingsShow, writeMeetingsShow } from "@/lib/local-state";
import {
  dayAndTime,
  groupByMonth,
  listNotice,
  matchTitles,
  meetingAt,
  meetingTitle,
  rowState,
  type MeetingsShow,
} from "@/lib/meetings/all-meetings";
import { pageTitle } from "@/lib/page-tree";
import { pagePath } from "@/lib/routes";
import { resultHref } from "@/lib/search-snippet";
import { useMembers } from "@/lib/use-members";
import { useAllMeetings, useIsOnline, useKnownMeetings, useMeetingSearch } from "./use-all-meetings";

const SHOW: ReadonlyArray<{ id: MeetingsShow; label: string }> = [
  { id: "mine", label: "Mine" },
  { id: "everyone", label: "Everyone" },
];

/** What the server answers at most; then the words are too few to find one. */
const SEARCH_MAX = 20;

const LINK = "font-semibold text-primary underline decoration-input underline-offset-[3px] hover:decoration-foreground";

/**
 * All meetings (KG-32), under the week: every meeting whose page the member
 * can open, by month, or only the ones they made or recorded.
 */
export function AllMeetings() {
  const { workspace, user } = useFrame();
  const orgId = workspace.id;
  const online = useIsOnline();
  const [show, setShow] = React.useState<MeetingsShow>(readMeetingsShow);
  const [text, setText] = React.useState("");
  const typed = text.trim();
  const { query, meetings } = useAllMeetings(orgId, show, user?.id ?? null, { screen: true });

  const choose = (next: MeetingsShow) => {
    setShow(next);
    writeMeetingsShow(next);
  };

  return (
    <section aria-labelledby="all-meetings-heading" className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <h2 id="all-meetings-heading" className="home-heading mr-auto text-[24px] font-bold leading-tight tracking-[-0.02em]">
          All meetings
        </h2>
        {typed ? null : (
          <div role="group" aria-label="Whose meetings" className="phone-chips flex gap-0.5 rounded-xl bg-selected p-1">
            {SHOW.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={show === s.id}
                onClick={() => choose(s.id)}
                className={cn(
                  "h-9 rounded-[9px] px-3.5 text-sm font-semibold transition-colors touch:h-11",
                  show === s.id ? "bg-background text-foreground shadow-[0_1px_2px_rgba(28,27,46,0.18)]" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={200}
          aria-label="Search meetings by title or notes"
          placeholder="Search titles and notes"
          className="phone-field h-11 w-full rounded-[10px] border-[1.5px] border-input bg-background px-3.5 text-[15px] sm:w-[280px]"
        />
      </div>
      {/* KG-M: said beside Everyone, that these are the ones they can open. */}
      <p className="mt-2 text-sm text-muted-foreground">
        {typed || show === "everyone" ? `Every meeting you can open in ${workspace.name}` : "Meetings you made or recorded"}
      </p>
      {typed ? (
        <Found orgId={orgId} typed={typed} online={online} />
      ) : (
        <Listed key={show} show={show} online={online} query={query} meetings={meetings} onEveryone={() => choose("everyone")} />
      )}
    </section>
  );
}

function Listed({
  show,
  online,
  query,
  meetings,
  onEveryone,
}: {
  show: MeetingsShow;
  online: boolean;
  query: ReturnType<typeof useAllMeetings>["query"];
  meetings: PublicMeeting[];
  onEveryone: () => void;
}) {
  const months = React.useMemo(() => groupByMonth(meetings), [meetings]);
  const more = query.hasNextPage;
  const notice = listNotice({
    online,
    loaded: query.data !== undefined,
    failed: query.isError && !query.isFetchNextPageError,
    rows: meetings.length,
    more,
  });
  const retry = (
    <button type="button" className={LINK} onClick={() => void query.refetch()}>
      Try again
    </button>
  );

  // Load more goes away on the last page: the first meeting it brought takes
  // the focus, so a keyboard carries on from there.
  const list = React.useRef<HTMLDivElement>(null);
  const [said, setSaid] = React.useState("");
  const [focusOn, setFocusOn] = React.useState<ReadonlySet<string> | null>(null);
  const loadMore = async () => {
    const before = query.data?.pages.length ?? 0;
    const result = await query.fetchNextPage();
    const brought = result.data?.pages[before]?.meetings ?? [];
    if (brought.length === 0) return;
    // How many there are now: "50 more" twice would be said once.
    setSaid(`${result.data!.pages.reduce((n, p) => n + p.meetings.length, 0)} meetings shown`);
    setFocusOn(new Set(brought.map((m) => m.id)));
  };
  // Once they are drawn, which on a slow device is not by the next frame.
  React.useEffect(() => {
    if (!focusOn) return;
    const first = [...(list.current?.querySelectorAll<HTMLElement>("[data-meeting]") ?? [])].find((el) => focusOn.has(el.dataset.meeting!));
    first?.focus({ preventScroll: true });
    // In the list but not drawn (all of them waiting for the trash): not later either.
    if (first || query.data?.pages.some((p) => p.meetings.some((m) => focusOn.has(m.id)))) setFocusOn(null);
  }, [focusOn, meetings, query.data]);

  return (
    <div ref={list} aria-busy={notice === "loading"}>
      {/* Always there, so what comes into it is announced. */}
      <p className="pt-4 text-[15px] text-muted-foreground empty:pt-0" role="status">
        {notice === "offline" ? "You're offline. These are the meetings kept on this device." : null}
        {notice === "offline-new" ? "You're offline. Only meetings not sent yet are on this device; the rest show here once you're back online." : null}
        {notice === "offline-empty" ? "You're offline, and no meetings are kept on this device. They show here once you're back online." : null}
        {notice === "failed" ? <>Couldn&apos;t load your meetings. {retry}</> : null}
        {notice === "stale" ? <>Couldn&apos;t check for newer meetings. {retry}</> : null}
        {notice === "empty" && show === "everyone" ? "No meetings yet. Record one, and it shows here." : null}
        {notice === "empty" && show === "mine" ? (
          <>
            You haven&apos;t made or recorded a meeting yet.{" "}
            <button type="button" className={LINK} onClick={onEveryone}>
              Show everyone&apos;s
            </button>
          </>
        ) : null}
        {notice === "loading" ? <span className="sr-only">Loading meetings</span> : null}
      </p>
      {notice === "loading"
        ? Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="flex h-[62px] items-center border-b">
              <Skeleton className="h-4 w-1/2" />
            </div>
          ))
        : null}
      {months.map((month) => (
        <section key={month.key} aria-labelledby={`month-${month.key}`} className="mt-6">
          <h3 id={`month-${month.key}`} className="phone-group border-b pb-2 text-sm font-semibold text-muted-foreground">
            {month.label}
          </h3>
          <ul>
            {month.meetings.map((m) => (
              <Row key={m.id} meeting={m} />
            ))}
          </ul>
        </section>
      ))}
      <p className="sr-only" role="status">
        {said}
      </p>
      {query.isFetchNextPageError && online ? (
        <p className="mt-4 text-[15px] text-muted-foreground" role="alert">
          Couldn&apos;t load more meetings.
        </p>
      ) : null}
      {more && online ? (
        <Button
          variant="secondary"
          className="mx-auto mt-5 flex h-11 touch:h-11 rounded-xl border-0 bg-selected px-5 text-[15px] font-semibold hover:bg-[var(--sidebar-hover)]"
          // Not `disabled`: that would drop the keyboard's focus while it loads.
          aria-disabled={query.isFetchingNextPage}
          onClick={() => {
            if (!query.isFetchingNextPage) void loadMore();
          }}
        >
          {query.isFetchingNextPage ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </div>
  );
}

const ROW = "meeting-row relative flex min-h-[62px] items-center gap-3 border-b py-2.5 hover:bg-hover";
// The title's link covers the row; what is above it can still be clicked.
const TITLE = "meeting-row-title block truncate text-[15px] font-semibold after:absolute after:inset-0";

function Row({ meeting }: { meeting: PublicMeeting }) {
  const { workspace, user } = useFrame();
  const members = useMembers(workspace.id);
  const at = meetingAt(meeting);
  const state = rowState(meeting);
  const under = meeting.filedUnder;
  return (
    <li className={ROW}>
      <AudioLines className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <Link href={pagePath(workspace.slug, meeting.pageId)} data-meeting={meeting.id} className={TITLE}>
          {meetingTitle(meeting)}
        </Link>
        <p className="meeting-row-sub flex min-w-0 flex-wrap gap-x-1.5 text-[13px] text-muted-foreground">
          <time dateTime={at.toISOString()}>{dayAndTime(at)}</time>
          <span aria-hidden>·</span>
          <span className="max-w-full truncate">{ownerName(meeting.createdBy, members.data ?? [], user?.id ?? null)}</span>
          {under ? (
            <>
              <span aria-hidden className="max-sm:hidden">
                ·
              </span>
              <span className="flex min-w-0 max-w-full gap-1 max-sm:basis-full">
                in{" "}
                <Link
                  href={pagePath(workspace.slug, under.pageId)}
                  className="relative z-[1] truncate underline decoration-input underline-offset-[3px] hover:text-foreground hover:decoration-foreground"
                >
                  {under.title.trim() || "Untitled"}
                </Link>
              </span>
            </>
          ) : null}
        </p>
      </div>
      {state ? (
        <span className={cn("shrink-0 text-[13px] font-semibold", state === "Not recorded" ? "text-muted-foreground" : "text-foreground")}>
          {state === "Needs notes" ? <span className="line-tag ink-mark px-1 py-px">{state}</span> : state}
        </span>
      ) : null}
    </li>
  );
}

/** What the search found; without the network, the titles this device knows. */
function Found({ orgId, typed, online }: { orgId: string; typed: string; online: boolean }) {
  const { workspace, user } = useFrame();
  const members = useMembers(orgId);
  const known = useKnownMeetings(orgId, user?.id ?? null);
  const { query, results: found, current } = useMeetingSearch(orgId, typed);
  const failed = !online || (current && query.isError);
  const waiting = !failed && (!current || query.data === undefined);
  const results = failed ? [] : found;
  const titles = failed ? matchTitles(known(), typed) : [];

  if (failed) {
    return (
      <>
        <p className="mt-4 text-[15px] text-muted-foreground" role="status">
          {online ? "Couldn't search your meetings. " : "You're offline, so notes can't be searched. "}
          {titles.length > 0 ? "These titles on this device match." : "No title on this device matches."}{" "}
          {online ? (
            <button type="button" className={LINK} onClick={() => void query.refetch()}>
              Try again
            </button>
          ) : null}
        </p>
        {groupByMonth(titles).map((month) => (
          <section key={month.key} aria-labelledby={`found-${month.key}`} className="mt-6">
            <h3 id={`found-${month.key}`} className="border-b pb-2 text-sm font-semibold text-muted-foreground">
              {month.label}
            </h3>
            <ul>
              {month.meetings.map((m) => (
                <Row key={m.id} meeting={m} />
              ))}
            </ul>
          </section>
        ))}
      </>
    );
  }
  return (
    <div aria-busy={waiting}>
      <p className="mt-4 text-[15px] text-muted-foreground" role="status">
        {waiting
          ? "Searching…"
          : results.length === 0
            ? "No meeting has these words in its title or notes."
            : results.length >= SEARCH_MAX
              ? `The ${SEARCH_MAX} best matches. Add a word to narrow them down.`
              : results.length === 1
                ? "1 meeting"
                : `${results.length} meetings`}
      </p>
      <ul className={cn("mt-2 border-t empty:hidden", waiting && "opacity-60")}>
        {results.map(({ page, snippet, blockId }) => {
          const at = new Date(page.createdAt);
          return (
            <li key={page.id} className={ROW}>
              <AudioLines className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <Link href={resultHref(pagePath(workspace.slug, page.id), blockId)} className={TITLE}>
                  {pageTitle(page)}
                </Link>
                {snippet ? <SnippetText snippet={snippet} lines={2} /> : null}
                <p className="truncate text-[13px] text-muted-foreground">
                  <time dateTime={at.toISOString()}>{at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</time>
                  {" · "}
                  {ownerName(page.createdBy, members.data ?? [], user?.id ?? null)}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
