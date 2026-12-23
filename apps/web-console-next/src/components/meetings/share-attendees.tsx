"use client";

// KX-4: "Share with attendees". The people of the invite, none ticked; each
// ticked one gets view of the page through the ordinary Share route, with its
// email. Whether guests read the transcript is its own choice, off until made.

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Users } from "lucide-react";
import type { PublicMeeting } from "@saas/contracts/meetings";
import type { GetPageAccessResponse, PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { attendeeRows, isGuestRow, sharedToast, shareLabel, type AttendeeRow } from "@/lib/meetings/attendees";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { keysAfterSharingChange, shareErrorMessage, type ShareMember } from "@/lib/sharing";
import { GUESTS_OFF } from "@/lib/workspace-settings";
import { useMeetingPrefs } from "./use-meeting-prefs";

/** Shown in Share when the meeting has an invite with other people on it, to who may share the page. */
export function ShareWithAttendees({ page, meeting, members, access }: { page: PublicPage; meeting: PublicMeeting | null; members: readonly ShareMember[]; access: GetPageAccessResponse }) {
  const { user } = useFrame();
  const [open, setOpen] = React.useState(false);
  const event = meeting?.calendarEvent;
  if (!meeting || !event || !access.canShare) return null;
  const rows = attendeeRows(event, user?.email, members, access, page);
  if (rows.length === 0) return null;
  return (
    <div className="px-3 pt-2">
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Users aria-hidden />
        Share with attendees
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[440px]" aria-describedby={undefined}>
          <DialogTitle>Share with attendees</DialogTitle>
          <Attendees page={page} meeting={meeting} rows={rows} guestsOff={access.allowed?.guests === false} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Attendees({ page, meeting, rows, guestsOff, onClose }: { page: PublicPage; meeting: PublicMeeting; rows: readonly AttendeeRow[]; guestsOff: boolean; onClose: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const keptPrivate = useMeetingPrefs(orgId).data?.workspace?.transcriptSharing === "recorder";
  const hasTranscript = meeting.state === "ready" && !meeting.transcriptDeletedAt;
  const was = meeting.transcriptForGuests ?? false;
  const [ticked, setTicked] = React.useState<ReadonlySet<string>>(new Set());
  const [transcript, setTranscript] = React.useState(was);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  // Given the page by now, and not yet said so: a try that failed halfway goes on from there.
  const given = React.useRef<AttendeeRow[]>([]);

  const chosen = rows.filter((r) => ticked.has(r.email) && !r.has);
  const changes = transcript !== was;
  const toggle = (email: string) =>
    setTicked((before) => {
      const next = new Set(before);
      if (!next.delete(email)) next.add(email);
      return next;
    });

  const share = async () => {
    setBusy(true);
    setProblem(null);
    let failed: string | null = null;
    // One at a time, as the Share dialog does it; whoever got it is not asked for again.
    for (const row of chosen) {
      try {
        await client.pages.grant(orgId, page.id, row.principal, "view");
        given.current.push(row);
        setTicked((before) => new Set([...before].filter((e) => e !== row.email)));
      } catch (err) {
        const e = err as { status?: number; code?: string };
        failed = e.code === "rate_limited" ? "That's all for this minute. Share with the rest in a moment." : `${row.name ?? row.email}: ${shareErrorMessage(e.status ?? 0, e.code)}`;
        break;
      }
    }
    try {
      // The transcript is opened only once everyone chosen has the page.
      const open = changes && !failed;
      if (given.current.length > 0 || open) {
        await client.meetings.share(orgId, meeting.id, { people: given.current.map((r) => r.principal), ...(open ? { transcript } : {}) });
      }
      if (!failed) toast(sharedToast(given.current.length));
      given.current = [];
    } catch (err) {
      failed = failed ?? ((err as { code?: string }).code === "turned_off_by_workspace" ? "This workspace doesn't let guests read transcripts." : "Couldn't save the choice about the transcript. Try again.");
    }
    await Promise.all([...keysAfterSharingChange(orgId), qk.meetingByPage(orgId, page.id)].map((queryKey) => qc.invalidateQueries({ queryKey })));
    setBusy(false);
    if (failed) setProblem(failed);
    else onClose();
  };

  return (
    <div className="min-w-0 space-y-4">
      <ul aria-label="Attendees" className="scrollbar-thin max-h-[min(320px,40dvh)] overflow-y-auto">
        {rows.map((row) => {
          const off = row.has || (guestsOff && isGuestRow(row));
          return (
            <li key={row.email}>
              <label className="flex min-h-10 items-center gap-2.5 rounded-sm px-1 py-1 text-sm has-[:enabled]:cursor-pointer has-[:enabled]:hover:bg-hover">
                <input type="checkbox" className="h-4 w-4 shrink-0 touch:h-5 touch:w-5" checked={ticked.has(row.email) && !off} disabled={off || busy} onChange={() => toggle(row.email)} />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate">{row.name ?? row.email}</span>
                  {row.name ? <span className="block truncate text-xs text-muted-foreground">{row.email}</span> : null}
                </span>
                {row.has ? <span className="shrink-0 text-xs text-muted-foreground">Has access</span> : null}
              </label>
            </li>
          );
        })}
      </ul>
      {guestsOff ? <p className="text-sm text-muted-foreground">{GUESTS_OFF}</p> : null}
      {hasTranscript && keptPrivate ? <p className="text-sm text-muted-foreground">Only who made or recorded the meeting can read its transcript.</p> : null}
      {hasTranscript && !keptPrivate ? (
        <div className="space-y-1 border-t pt-3 text-sm">
          {guestsOff && !was ? null : (
            <label className="flex min-h-8 cursor-pointer items-center gap-2.5 px-1">
              <input type="checkbox" className="h-4 w-4 shrink-0 touch:h-5 touch:w-5" checked={transcript} disabled={busy} onChange={(e) => setTranscript(e.target.checked)} />
              Guests of this page can read the transcript
            </label>
          )}
          <p className="px-1 text-muted-foreground">Members who can open this page can read it too.</p>
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="quiet" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void share()} loading={busy} disabled={chosen.length === 0 && !changes}>
          {shareLabel(chosen.length)}
        </Button>
      </DialogFooter>
    </div>
  );
}
