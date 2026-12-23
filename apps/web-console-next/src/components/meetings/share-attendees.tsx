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
import { attendeeRows, guestTranscriptLine, guestTranscriptPaused, isGuestRow, sharedToast, shareLabel, type AttendeeRow } from "@/lib/meetings/attendees";
import { runShare } from "@/lib/meetings/share-run";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { keysAfterSharingChange, shareErrorMessage, type ShareMember } from "@/lib/sharing";
import { GUESTS_OFF, TURNED_OFF_CODE } from "@/lib/workspace-settings";
import { useMeetingPrefs } from "./use-meeting-prefs";

/**
 * Shown in Share when the meeting has an invite with other people on it, to
 * who may share the page. `members` null: not known yet, and a colleague would
 * be taken for a guest.
 */
export function ShareWithAttendees({ page, meeting, members, access }: { page: PublicPage; meeting: PublicMeeting | null; members: readonly ShareMember[] | null; access: GetPageAccessResponse }) {
  const { user } = useFrame();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const event = meeting?.calendarEvent;
  if (!meeting || !event || !access.canShare || !members) return null;
  const rows = attendeeRows(event, user?.email, members, access, page);
  if (rows.length === 0) return null;
  return (
    <div className="px-3 pt-2">
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Users aria-hidden />
        Share with attendees
      </Button>
      <Dialog open={open} onOpenChange={(next) => (busy ? undefined : setOpen(next))}>
        <DialogContent className="max-w-[440px]" aria-describedby={undefined}>
          <DialogTitle>Share with attendees</DialogTitle>
          <Attendees page={page} meeting={meeting} rows={rows} guestsOff={access.allowed?.guests === false} busy={busy} onBusy={setBusy} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Whether people from outside may read the transcript; for everyone who may share the page, not only who has the invite. */
export function GuestTranscript({ page, meeting, access }: { page: PublicPage; meeting: PublicMeeting | null; access: GetPageAccessResponse | undefined }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const kept = useMeetingPrefs(workspace.id).data?.workspace?.transcriptSharing === "recorder";
  if (!meeting?.transcriptForGuests || meeting.transcriptDeletedAt) return null;
  const close = async () => {
    setBusy(true);
    try {
      await client.meetings.share(workspace.id, meeting.id, { transcript: false });
      await qc.invalidateQueries({ queryKey: qk.meetingByPage(workspace.id, page.id) });
    } catch {
      toast("Couldn't close the transcript");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-3 mt-2 flex items-center gap-2 rounded-sm bg-hover px-2 py-1.5 text-xs">
      <span className="min-w-0 flex-1">{kept || access?.allowed?.guests === false ? guestTranscriptPaused() : guestTranscriptLine(workspace.name)}</span>
      <Button size="sm" variant="secondary" loading={busy} onClick={() => void close()}>
        Stop
      </Button>
    </div>
  );
}

function Attendees({ page, meeting, rows, guestsOff, busy, onBusy, onClose }: { page: PublicPage; meeting: PublicMeeting; rows: readonly AttendeeRow[]; guestsOff: boolean; busy: boolean; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const keptPrivate = useMeetingPrefs(orgId).data?.workspace?.transcriptSharing === "recorder";
  const hasTranscript = meeting.state === "ready" && !meeting.transcriptDeletedAt;
  const was = meeting.transcriptForGuests ?? false;
  const [ticked, setTicked] = React.useState<ReadonlySet<string>>(new Set());
  // Only what the member touches is sent: a colleague may change it meanwhile.
  const [wanted, setWanted] = React.useState<boolean | null>(null);
  const transcript = wanted ?? was;
  const [problem, setProblem] = React.useState<string | null>(null);

  const chosen = rows.filter((r) => ticked.has(r.email) && !r.has);
  const changes = transcript !== was;
  const toggle = (email: string) =>
    setTicked((before) => {
      const next = new Set(before);
      if (!next.delete(email)) next.add(email);
      return next;
    });

  const share = async () => {
    onBusy(true);
    setProblem(null);
    const { given, failure } = await runShare(
      {
        asShown: async () => ((await client.meetings.getByPage(orgId, page.id))?.transcriptForGuests ?? false) === was,
        // Never less than they have, whoever gave it since this was opened.
        grant: (row) => client.pages.grant(orgId, page.id, row.principal, "view", { onlyRaise: true }),
        finish: (people, open) => client.meetings.share(orgId, meeting.id, { people: people.map((r) => r.principal), ...(open === undefined ? {} : { transcript: open }) }),
      },
      chosen,
      // Unticked is said even where it looked shut: it is what they want, whatever a colleague did since.
      wanted === false ? false : changes ? true : undefined,
    );
    await Promise.all([...keysAfterSharingChange(orgId), qk.meetingByPage(orgId, page.id)].map((queryKey) => qc.invalidateQueries({ queryKey })));
    onBusy(false);
    if (!failure) {
      toast(sharedToast(given.length));
      onClose();
      return;
    }
    setTicked((before) => new Set([...before].filter((e) => !given.some((r) => r.email === e))));
    const e = (failure.error ?? {}) as { status?: number; code?: string };
    if (failure.step === "transcript") setProblem(e.code === TURNED_OFF_CODE ? "This workspace doesn't let guests read transcripts." : "Couldn't save the choice about the transcript. Try again.");
    else if (failure.step === "changed") {
      setWanted(null);
      setProblem(failure.error ? "Couldn't check who can read the transcript, so nothing was shared. Try again." : "Someone just changed whether guests can read the transcript, so nothing was shared. Look at it, then share again.");
    } else setProblem(e.code === "rate_limited" ? "That's all for this minute. Share with the rest in a moment." : `${failure.row.name ?? failure.row.email}: ${shareErrorMessage(e.status ?? 0, e.code)}`);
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
              <input type="checkbox" className="h-4 w-4 shrink-0 touch:h-5 touch:w-5" checked={transcript} disabled={busy} onChange={(e) => setWanted(e.target.checked)} />
              {guestsOff ? guestTranscriptPaused() : guestTranscriptLine(workspace.name)}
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
