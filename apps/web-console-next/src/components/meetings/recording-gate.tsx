"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PublicMeeting, RecordingCheckResponse, RecordingVerdict } from "@saas/contracts/meetings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { isNetworkError } from "@/lib/meetings/offline-meeting";
import { endedText, recordingRefusal, verdictText, type RuleWords } from "@/lib/meetings/rules";
import { outboxFor } from "@/lib/outbox-runtime";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useMeetingPrefs } from "./use-meeting-prefs";

/** An answer this fresh is used as it is, so Record starts at once on a page just opened. */
const CHECK_FRESH_MS = 60_000;
/** How long Record waits for the answer. */
const CHECK_WAIT_MS = 3_000;

/**
 * KW-3: before the microphone opens, what the workspace's rules say of this
 * meeting. The server checks what arrives whatever is answered here.
 */
export function useRecordingGate(orgId: string, meeting: PublicMeeting, mayRecordHere: boolean) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  // Undefined while not known; with none there is nothing to ask, and Record starts at once.
  const known = useMeetingPrefs(orgId).data?.workspace?.hasRecordingRules;
  const hasRules = known ?? false;
  const key = React.useMemo(() => qk.recordingCheck(orgId, meeting.id), [orgId, meeting.id]);
  const [asked, setAsked] = React.useState<{ rule: RecordingVerdict; go: () => void } | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Which press is the one being answered: Cancel, a new press and leaving the
  // page each end the last, so a late answer never opens the microphone.
  const turn = React.useRef(0);
  React.useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );
  const cancel = () => {
    turn.current += 1;
    setBusy(false);
    setAsked(null);
  };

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
      if (known === false) return go();
      const mine = ++turn.current;
      const outbox = outboxFor(orgId);
      let rule: RecordingVerdict | null = null;
      setBusy(true);
      try {
        if (navigator.onLine === false) throw new Error("offline");
        // A meeting made a moment ago is not on the server until its create lands.
        const answer = Promise.resolve(outbox?.isPendingCreate(meeting.id) ? outbox.whenCreated(meeting.id, { failOffline: true }) : null).then(() => read(CHECK_FRESH_MS));
        const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("late")), CHECK_WAIT_MS));
        rule = (await Promise.race([answer, late])).rule;
      } catch {
        rule = qc.getQueryData<RecordingCheckResponse>(key)?.rule ?? null;
        if (!rule && hasRules && mine === turn.current) toast("Your workspace's recording rules couldn't be checked. If they don't allow this recording, it will be deleted");
      }
      if (mine !== turn.current) return;
      setBusy(false);
      if (rule) setAsked({ rule, go });
      else go();
    },
    [hasRules, known, key, meeting.id, orgId, qc, read, toast],
  );

  const accept = async () => {
    if (!asked) return;
    const { rule, go } = asked;
    if (rule.action !== "confirm") {
      setAsked(null);
      return go();
    }
    const mine = turn.current;
    const confirmation = { ruleId: rule.ruleId, version: rule.version };
    setBusy(true);
    try {
      const next = await client.meetings.confirmRecording(orgId, meeting.id, confirmation);
      qc.setQueryData(key, next);
      if (mine !== turn.current) return;
      if (next.rule) setAsked({ rule: next.rule, go });
      else {
        setAsked(null);
        go();
      }
    } catch (err) {
      if (mine !== turn.current) return;
      const outbox = outboxFor(orgId);
      if (recordingRefusal(err) || !isNetworkError(err) || !outbox) return toast("Couldn't confirm. Try again");
      // Offline: the confirmation goes ahead of the recording.
      await outbox.enqueue({ kind: "meeting.confirm", id: meeting.id, pageId: meeting.pageId, ...confirmation }, { label: meeting.title });
      if (mine !== turn.current) return;
      setAsked(null);
      go();
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };

  return { pass, busy, dialog: <RuleDialog rule={asked?.rule ?? null} busy={busy} onAccept={() => void accept()} onClose={cancel} /> };
}

/** A rule in the admin's words, and what the member can do about it before recording. */
function RuleDialog({ rule, busy, onAccept, onClose }: { rule: RecordingVerdict | null; busy: boolean; onAccept: () => void; onClose: () => void }) {
  return (
    <RuleText rule={rule} words={verdictText} onClose={onClose}>
      {(go) =>
        go ? (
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
        )
      }
    </RuleText>
  );
}

/** A rule that ended a recording: read, and nothing to accept. */
export function RecordingEndedDialog({ rule, onClose }: { rule: RecordingVerdict | null; onClose: () => void }) {
  return (
    <RuleText rule={rule} words={endedText} onClose={onClose}>
      {() => <Button onClick={onClose}>OK</Button>}
    </RuleText>
  );
}

function RuleText({
  rule,
  words,
  onClose,
  children,
}: {
  rule: RecordingVerdict | null;
  words: (rule: RecordingVerdict) => RuleWords;
  onClose: () => void;
  children: (go: string | null) => React.ReactNode;
}) {
  // Kept while the dialog closes.
  const last = React.useRef(rule);
  if (rule) last.current = rule;
  if (!last.current) return null;
  const { title, text, go } = words(last.current);
  return (
    <Dialog open={rule !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent hideClose className="max-w-[380px]">
        <div className="space-y-1">
          <DialogTitle className="text-sm">{title}</DialogTitle>
          <DialogDescription className="whitespace-pre-wrap break-words">{text}</DialogDescription>
        </div>
        <DialogFooter>{children(go)}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
