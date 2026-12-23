"use client";

// KX-5: a recurring meeting is filed where its last one was. On a meeting's
// page, once its member has put it somewhere, this offers to put every one of
// the series there; and says so when the place they chose is no longer there.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicMeeting, SeriesResponse } from "@saas/contracts/meetings";
import type { PublicPage } from "@saas/contracts/pages";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { readSeriesDeclined, writeSeriesDeclined } from "@/lib/local-state";
import { onMeetingOpApplied } from "@/lib/meetings/offline-meeting";
import { refreshMeetingLists } from "@/lib/meetings/all-meetings-cache";
import { seriesLine, type SeriesLine } from "@/lib/meetings/series";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useMeetingWaiting } from "./use-meetings";

export interface MeetingSeriesState {
  line: SeriesLine | null;
  /** Every one goes where this one is. */
  filedHere: boolean;
  remember: () => Promise<void>;
  forget: () => Promise<void>;
  decline: () => void;
  busy: boolean;
}

export function useMeetingSeries(orgId: string, meeting: PublicMeeting | null, page: PublicPage, enabled: boolean): MeetingSeriesState {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const meetingId = meeting?.id ?? "";
  const seriesId = meeting?.calendarEvent?.seriesId;
  const made = useMeetingWaiting(orgId, meetingId).created;
  // Where the page is now is part of the question.
  const key = qk.meetingSeries(orgId, meetingId, page.parentId ?? page.teamspaceId ?? "");
  const q = useQuery<SeriesResponse>({
    queryKey: key,
    queryFn: () => client.meetings.series(orgId, meetingId),
    enabled: enabled && Boolean(seriesId) && made && page.trashedAt === null,
    staleTime: 30_000,
    retry: 1,
  });
  const series = q.data?.series ?? null;
  const [busy, setBusy] = React.useState(false);
  const [declined, setDeclined] = React.useState(0);

  // The server files a new one as it is made: the page is somewhere else then.
  React.useEffect(
    () =>
      onMeetingOpApplied((e) => {
        if (e.meetingId !== meetingId || e.kind !== "meeting.create" || !seriesId) return;
        void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
      }),
    [meetingId, orgId, qc, seriesId],
  );

  const line = React.useMemo(() => {
    const found = seriesLine(series);
    return found?.kind === "offer" && readSeriesDeclined(orgId, seriesId ?? "", found.placeId) ? null : found;
    // `declined`: what was read from the device has changed.
  }, [series, orgId, seriesId, declined]);

  const act = async (action: "forget" | { remember: { others: boolean } }, failed: string) => {
    setBusy(true);
    try {
      qc.setQueryData(key, await client.meetings.series(orgId, meetingId, action));
      // Agreed to, this one goes there too: its page is somewhere else then.
      if (action !== "forget" && line?.kind === "shared") {
        void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
        void refreshMeetingLists(qc, orgId);
      }
    } catch {
      toast(failed);
      void q.refetch();
    } finally {
      setBusy(false);
    }
  };

  return {
    line,
    filedHere: series?.state === "here",
    // With what the line said: the server holds them to no more than that.
    remember: () => act({ remember: { others: line?.kind === "shared" || (line?.kind === "offer" && line.others) } }, "Couldn't save where they go"),
    forget: () => act("forget", "Couldn't change where they go"),
    decline: () => {
      if (line?.kind === "offer") writeSeriesDeclined(orgId, seriesId ?? "", line.placeId);
      setDeclined((n) => n + 1);
    },
    busy,
  };
}

export function SeriesFiling({ series }: { series: MeetingSeriesState }) {
  const { line } = series;
  if (!line) return null;
  return (
    <div role="status" className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-hover px-3 py-2 text-sm">
      <span className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
        {line.text}
        {line.more ? <span className="block text-muted-foreground">{line.more}</span> : null}
      </span>
      <span className="flex gap-2">
        {line.kind === "offer" ? (
          <>
            <Button size="sm" variant="secondary" loading={series.busy} onClick={() => void series.remember()}>
              File them here
            </Button>
            <Button size="sm" variant="quiet" disabled={series.busy} onClick={series.decline}>
              Not now
            </Button>
          </>
        ) : line.kind === "shared" ? (
          <>
            <Button size="sm" variant="secondary" loading={series.busy} onClick={() => void series.remember()}>
              File them there
            </Button>
            <Button size="sm" variant="quiet" disabled={series.busy} onClick={() => void series.forget()}>
              Stop filing them
            </Button>
          </>
        ) : (
          <Button size="sm" variant="secondary" loading={series.busy} onClick={() => void series.forget()}>
            OK
          </Button>
        )}
      </span>
    </div>
  );
}
