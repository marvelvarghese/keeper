"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PublicMeeting, RecordingCheckResponse, RecordingVerdict } from "@saas/contracts/meetings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { isNetworkError } from "@/lib/meetings/offline-meeting";
import { recordingRefusal, verdictText } from "@/lib/meetings/rules";
import { outboxFor } from "@/lib/outbox-runtime";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useMeetingPrefs } from "./use-meeting-prefs";

/** An answer this fresh is used as it is, so Record starts at once on a page just opened. */
const CHECK_FRESH_MS = 60_000;
/** How long Record waits for the answer. */
const CHECK_WAIT_MS = 5_000;

/**
 * KW-3: before the microphone opens, what the workspace's rules say of this
 * meeting. The server checks what arrives whatever is answered here.
 */
export function useRecordingGate(orgId: string, meeting: PublicMeeting, mayRecordHere: boolean) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const hasRules = useMeetingPrefs(orgId).data?.workspace?.hasRecordingRules ?? false;
  const key = React.useMemo(() => qk.recordingCheck(orgId, meeting.id), [orgId, meeting.id]);
  const [asked, setAsked] = React.useState<{ rule: RecordingVerdict; go: () => void } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const read = React.useCallback(
    (staleTime: number) => qc.fetchQuery<RecordingCheckResponse>({ queryKey: key, queryFn: () => client.meetings.checkRecording(orgId, meeting.id), staleTime, retry: false }),
    [client, key, meeting.id, orgId, qc],
  );
  // Asked as the page opens, so there is an answer when Record is pressed, offline too.
  React.useEffect(() => {
    if (mayRecordHere && hasRules && !outboxFor(orgId)?.isPendingCreate(meeting.id)) void read(CHECK_FRESH_MS).catch(() => undefined);
  }, [mayRecordHere, hasRules, orgId, meeting.id, read]);

  /** Run `go` once the rules allow it, asking the member if one of them says to. */
  const pass = React.useCallback(
    async (go: () => void) => {
      const outbox = outboxFor(orgId);
      const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("late")), CHECK_WAIT_MS));
      let rule: RecordingVerdict | null = null;
      setBusy(true);
      try {
        if (navigator.onLine === false) throw new Error("offline");
        // A meeting made a moment ago is not on the server until its create lands.
        const answer = Promise.resolve(outbox?.isPendingCreate(meeting.id) ? outbox.whenCreated(meeting.id, { failOffline: true }) : null).then(() => read(CHECK_FRESH_MS));
        rule = (await Promise.race([answer, late])).rule;
      } catch {
        rule = qc.getQueryData<RecordingCheckResponse>(key)?.rule ?? null;
        if (!rule && hasRules) toast("Your workspace's recording rules couldn't be checked. If they don't allow this recording, it will be deleted");
      } finally {
        setBusy(false);
      }
      if (rule) setAsked({ rule, go });
      else go();
    },
    [hasRules, key, meeting.id, orgId, qc, read, toast],
  );

  const accept = async () => {
    if (!asked) return;
    const { rule, go } = asked;
    if (rule.action !== "confirm") {
      setAsked(null);
      return go();
    }
    setBusy(true);
    try {
      const next = await client.meetings.confirmRecording(orgId, meeting.id, rule.ruleId);
      qc.setQueryData(key, next);
      if (next.rule) setAsked({ rule: next.rule, go });
      else {
        setAsked(null);
        go();
      }
    } catch (err) {
      const outbox = outboxFor(orgId);
      if (recordingRefusal(err) || !isNetworkError(err) || !outbox) return toast("Couldn't confirm. Try again");
      // Offline: the confirmation goes ahead of the recording.
      await outbox.enqueue({ kind: "meeting.confirm", id: meeting.id, pageId: meeting.pageId, ruleId: rule.ruleId }, { label: meeting.title });
      setAsked(null);
      go();
    } finally {
      setBusy(false);
    }
  };

  return { pass, busy, dialog: <RuleDialog rule={asked?.rule ?? null} busy={busy} onAccept={() => void accept()} onClose={() => setAsked(null)} /> };
}

/** A rule in the admin's words, and what the member can do about it. */
export function RuleDialog({ rule, note, busy = false, onAccept, onClose }: { rule: RecordingVerdict | null; note?: string; busy?: boolean; onAccept: () => void; onClose: () => void }) {
  // Kept while the dialog closes.
  const last = React.useRef(rule);
  if (rule) last.current = rule;
  if (!last.current) return null;
  const { title, text, go } = verdictText(last.current);
  return (
    <Dialog open={rule !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent hideClose className="max-w-[380px]">
        <div className="space-y-1">
          <DialogTitle className="text-sm">{title}</DialogTitle>
          <DialogDescription className="whitespace-pre-wrap break-words">{text}</DialogDescription>
          {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
        </div>
        <DialogFooter>
          {go ? (
            <>
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button loading={busy} onClick={onAccept}>
                {go}
              </Button>
            </>
          ) : (
            <Button onClick={onClose}>OK</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
