"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Copy, Mail, Mic, PanelRight, RotateCw, Search, Sparkles, Square, Trash2, X } from "lucide-react";
import { useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { AuthUser } from "@saas/contracts/auth";
import {
  hasTimes,
  SPEAKER_KEY_PATTERN,
  SPEAKER_NAME_MAX_LENGTH,
  type GetTranscriptResponse,
  type PublicMeeting,
  type TranscriptSegment,
  type TranscriptSpeaker,
} from "@saas/contracts/meetings";
import { Letter } from "@/components/phone/letter";
import { usePhone } from "@/components/phone/use-phone";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  readKeepSlides,
  readRecordingConsent,
  readScreenRecordingExplained,
  writeKeepSlides,
  writeRecordingConsent,
  writeScreenRecordingExplained,
  writeSlidesOffFor,
} from "@/lib/local-state";
import {
  isNearBottom,
  liveStatusLine,
  mergeTranscript,
  transcriptSpeaker,
  type LiveTranscriptStore,
} from "@/lib/meetings/live-transcript";
import { canEnhance, chunkSummary, enhanceOutcome, formatElapsed, formatStamp } from "@/lib/meetings/meeting-flow";
import { hasPendingEnhance, onMeetingOpApplied, overlayMeeting } from "@/lib/meetings/offline-meeting";
import { needsScreenRecordingExplainer, SCREEN_RECORDING_EXPLAINER } from "@/lib/meetings/native-capture";
import { awaitsNotes, runProblem, WATCH_NOTES_EVERY_MS } from "@/lib/meetings/auto-notes";
import { TRANSCRIPT_PRIVATE } from "@/lib/meetings/workspace-choices";
import { deletesLine } from "@/lib/meetings/retention";
import { slidesLine, withSlides } from "@/lib/meetings/slides";
import { findInTranscript, markText, nameSuggestions, stepMatch, transcriptText, type TranscriptMatch } from "@/lib/meetings/transcript-tools";
import { DETECT, followLabel, languageOptions } from "@/lib/meetings/vocabulary";
import { pickerValue } from "@/lib/meetings/templates";
import { onPageCall } from "@/lib/phone/page-call";
import { outboxFor } from "@/lib/outbox-runtime";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useLiveSnapshot, useLiveViewer } from "./use-live-transcript";
import { useMeetingPrefs } from "./use-meeting-prefs";
import { useMeetingTemplates, useMeetingWaiting, useSetMeeting, useTranscript } from "./use-meetings";
import { useMeetingRecording, type MeetingRecording } from "./use-meeting-recording";
import { takeRecordOnOpen } from "@/lib/calendar";
import { meetNamesLine } from "@/lib/meetings/meet-names";
import { segmentAt } from "@/lib/meetings/stamps";
import { localDay } from "@/lib/todos";
import { useFrame } from "@/components/app/frame-context";
import { useCallEnded } from "./desktop-calls";
import { SlideCard, useSnapshots } from "./slide-card";
import { RecordingNotice } from "./recording-notice";
import { RecordingEndedDialog, useRecordingGate } from "./recording-gate";

/**
 * The meeting screen's parts (KG-5), on a page that holds a meeting:
 *
 *   MeetingBar          under the title: Record / Stop, the time, the upload
 *                       status, "Share a tab's audio", Transcript, the
 *                       template picker (KG-8) and Enhance
 *   RecordingIndicator  in the top bar for the whole recording
 *   TranscriptPanel     beside the page: the segments, `[mm:ss]` and speaker;
 *                       while recording (KG-7) the live segments as they
 *                       arrive, with a Live / Reconnecting… / Offline line
 *
 * The consent notice shows before the first recording in a workspace. Inside
 * the desktop app on macOS (KG-11), the first recording with the call's audio
 * first explains the Screen Recording permission macOS is about to ask for.
 *
 * KG-10: a meeting whose ops wait on this device (made offline, recorded
 * offline, stopped offline) says so: "kept on this device", "the transcript
 * comes once you're back online"; Enhance pressed then is queued behind Stop.
 */

export function MeetingBar({
  orgId,
  meeting,
  editable,
  hasNotes,
  transcriptOpen,
  onToggleTranscript,
  onEnhanced,
  indicatorSlot,
  live,
  onFollowUp,
}: {
  orgId: string;
  meeting: PublicMeeting;
  /** The page's live transcript (KG-7): this bar's recording writes to it. */
  live: LiveTranscriptStore;
  editable: boolean;
  hasNotes: boolean;
  transcriptOpen: boolean;
  onToggleTranscript: () => void;
  /** Enhance wrote to the page: pull the document so the editor shows it. */
  onEnhanced: () => Promise<void>;
  /** Where the recording indicator goes (the top bar's title slot). */
  indicatorSlot: HTMLElement | null;
  /** KX-2: open the follow-up; null for who has none. */
  onFollowUp: (() => void) | null;
}) {
  const rec = useMeetingRecording(orgId, meeting, live);
  // KG-20: the desktop app saw the call end while this records.
  const callEnded = useCallEnded(rec.phase === "recording");
  const waiting = useMeetingWaiting(orgId, meeting.id);
  const templates = useMeetingTemplates(orgId);
  // KW-4: AI notes are off here, or their transcript is not for this member.
  const notesOff = useMeetingPrefs(orgId).data?.workspace?.aiNotes === false || meeting.transcriptShared === false;
  // KG-10: an Enhance the outbox ran: pull the document so the editor shows it.
  const enhanced = React.useRef(onEnhanced);
  enhanced.current = onEnhanced;
  React.useEffect(
    () =>
      onMeetingOpApplied((e) => {
        if (e.meetingId === meeting.id && e.kind === "meeting.enhance") void enhanced.current();
      }),
    [meeting.id],
  );
  // The template Enhance follows: the meeting's, while the workspace has it,
  // else General. Unknown until the list loads: Enhance then names none and
  // the server uses the meeting's.
  const templateId = templates.data ? pickerValue(meeting.templateId, templates.data) : undefined;
  const [shareTab, setShareTab] = React.useState(false);
  // KY-1: only of a shared tab or window, in a browser, and where the workspace keeps slides.
  const workspaceChoices = useMeetingPrefs(orgId).data?.workspace;
  const slidesOffered = rec.support.tabAudio && !rec.support.native && workspaceChoices?.snapshots === true;
  const [keepSlides, setKeepSlides] = React.useState(false);
  React.useEffect(() => setKeepSlides(readKeepSlides(meeting.id)), [meeting.id]);
  const [consentOpen, setConsentOpen] = React.useState(false);
  const [screenExplainerOpen, setScreenExplainerOpen] = React.useState(false);

  // After consent: on macOS in the desktop app, explain Screen Recording
  // before macOS asks (risk KG-K); then record.
  const startRecording = () => {
    const wantsCallAudio = shareTab && rec.support.tabAudio;
    if (needsScreenRecordingExplainer(rec.support.native, wantsCallAudio, readScreenRecordingExplained())) {
      setScreenExplainerOpen(true);
      return;
    }
    void rec.start({ shareTab: wantsCallAudio, slides: wantsCallAudio && slidesOffered && keepSlides });
  };

  // KW-3: what the workspace's rules say comes before anything else.
  const canRecordHere = editable && (rec.phase === "idle" || rec.phase === "interrupted") && !meeting.stoppedByParticipant;
  const gate = useRecordingGate(orgId, meeting, canRecordHere);
  const record = () =>
    void gate.pass(() => {
      if (!readRecordingConsent(orgId)) {
        setConsentOpen(true);
        return;
      }
      startRecording();
    });

  // KG-15: "Take notes and record" from a calendar event — press Record once
  // as the page opens, when the recorder is ready. Asked once per page.
  const autoRecord = React.useRef<boolean | null>(null);
  if (autoRecord.current === null) autoRecord.current = editable && takeRecordOnOpen(meeting.pageId);
  React.useEffect(() => {
    if (!autoRecord.current || rec.phase !== "idle") return;
    autoRecord.current = false;
    if (meeting.stoppedByParticipant) return;
    record();
    // Once, when the recorder is first idle: `record` is re-made every render.
  }, [rec.phase]);

  // KZ-21: on a phone the bar is two lines and one button. What else it has is
  // behind "Meeting options", in the page's menu too; once there are notes the
  // bar is away until it is asked for, and the page has its usual foot.
  const phone = usePhone();
  const [more, setMore] = React.useState(false);
  React.useEffect(() => (phone ? onPageCall("meeting", () => setMore((on) => !on)) : undefined), [phone]);
  const resting = phone && !more && meetingRests(meeting) && rec.phase !== "recording" && rec.phase !== "stopping";
  const mainIsNotes = rec.phase === "ready" || rec.phase === "failed";

  return (
    <>
      {indicatorSlot && rec.phase === "recording"
        ? createPortal(<RecordingIndicator elapsedMs={rec.elapsedMs} slides={rec.slides.kind === "on"} />, indicatorSlot)
        : null}
      {callEnded.ended ? (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-2 text-[15px]">
          <span>The call ended. Stop recording?</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              callEnded.dismiss();
              void rec.stop();
            }}
          >
            Stop recording
          </Button>
          <Button size="sm" variant="quiet" onClick={callEnded.dismiss}>
            Keep recording
          </Button>
        </div>
      ) : null}
      {/* Floats at the foot of the page, so Stop and Enhance (KP-13) and the
          notice (KW-1) stay in reach while the notes grow. */}
      <div className="meeting-bar-box pointer-events-none sticky bottom-5 z-20 mb-5 mt-10 [&>*]:pointer-events-auto" data-over-foot={phone && meetingRests(meeting) ? "" : undefined} hidden={resting}>
        {rec.phase === "recording" ? <RecordingNotice orgId={orgId} meeting={meeting} hearsCall={rec.hasTabAudio} slides={rec.slides.kind === "on" || (rec.slides.kind === "none" && rec.slides.kept > 0)} covered={transcriptOpen} /> : null}
        <div
          role="region"
          aria-label="Meeting"
          // KP-13: the canvas's control bar, dark ink.
          data-more={more ? "" : undefined}
          data-main={mainIsNotes ? "notes" : "record"}
          className="meeting-bar ink-bar mx-auto flex w-fit max-w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-[22px] py-2.5 pl-5 pr-2.5 text-[15px] shadow-[0_14px_34px_-10px_rgba(28,27,46,0.45)]"
        >
          {phone ? <PhoneBarWords rec={rec} meeting={meeting} waiting={waiting.pending} editable={editable} /> : null}
          <RecordControls
            rec={rec}
            waiting={waiting.pending}
            stopped={meeting.stoppedByParticipant ?? false}
            editable={editable}
            shareTab={shareTab}
            onShareTab={setShareTab}
            keepSlides={slidesOffered ? keepSlides : null}
            onKeepSlides={(on) => {
              setKeepSlides(on);
              writeKeepSlides(meeting.id, on);
            }}
            onStopSlides={() => {
              rec.stopSlides();
              setKeepSlides(false);
              writeSlidesOffFor(meeting.id);
            }}
            checking={gate.busy}
          onRecord={record}
          />
          <div className="meeting-bar-rest ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            {more ? (
              <button type="button" aria-label="Close meeting options" onClick={() => setMore(false)} className="meeting-bar-more">
                <X aria-hidden />
              </button>
            ) : null}
            <Button
              variant="quiet"
              aria-pressed={transcriptOpen}
              onClick={onToggleTranscript}
              className={cn("max-md:hidden h-11 rounded-[14px] px-3.5 font-semibold", transcriptOpen && "bg-selected text-foreground")}
            >
              <PanelRight aria-hidden />
              Transcript
            </Button>
            {onFollowUp && meeting.notesAt && rec.phase !== "recording" && rec.phase !== "stopping" ? (
              <Button variant="quiet" onClick={onFollowUp} className="meeting-option h-11 rounded-[14px] px-3.5 font-semibold">
                <Mail aria-hidden />
                Follow-up
              </Button>
            ) : null}
            {editable ? (
              <>
                {waiting.created && canSetLanguage(rec.phase) ? (
                  <span className="meeting-option">
                    <LanguagePicker orgId={orgId} meeting={meeting} />
                  </span>
                ) : null}
                {waiting.created && !notesOff ? (
                  <span className="meeting-option">
                    <TemplatePicker orgId={orgId} meeting={meeting} value={templateId} />
                  </span>
                ) : null}
                {notesOff ? null : (
                  <EnhanceButton
                    orgId={orgId}
                    meeting={meeting}
                    waiting={waiting.pending}
                    templateId={templateId}
                    hasNotes={hasNotes}
                    busyElsewhere={rec.phase === "recording" || rec.phase === "stopping"}
                    onEnhanced={onEnhanced}
                  />
                )}
              </>
            ) : null}
          </div>
        </div>
      </div>
      {gate.dialog}
      <RecordingEndedDialog rule={rec.refusedBy} onClose={rec.readRefusal} />
      <ConsentDialog
        open={consentOpen}
        onOpenChange={setConsentOpen}
        onContinue={() => {
          writeRecordingConsent(orgId);
          setConsentOpen(false);
          startRecording();
        }}
      />
      <ScreenRecordingDialog
        open={screenExplainerOpen}
        onOpenChange={setScreenExplainerOpen}
        onContinue={() => {
          writeScreenRecordingExplained();
          setScreenExplainerOpen(false);
          void rec.start({ shareTab: shareTab && rec.support.tabAudio });
        }}
      />
    </>
  );
}

/** Nothing is recorded any more and the notes are written: a phone's page is then like any other. */
export function meetingRests(meeting: Pick<PublicMeeting, "state" | "notesAt">): boolean {
  return Boolean(meeting.notesAt) && (meeting.state === "ready" || meeting.state === "failed");
}

/** What a phone's bar says (KZ-21): where the meeting is, and a smaller line under it. */
function PhoneBarWords({ rec, meeting, waiting, editable }: { rec: MeetingRecording; meeting: PublicMeeting; waiting: boolean; editable: boolean }) {
  const line = (title: React.ReactNode, under: string | null) => (
    <span className="meeting-bar-words" role="status">
      <b>{title}</b>
      {under ? <small>{under}</small> : null}
    </span>
  );
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  if (rec.phase === "recording") {
    const summary = chunkSummary(rec.chunks);
    const kept = rec.deferred || summary.saved > 0;
    return (
      <span className="meeting-bar-words">
        <b>
          <i className="meeting-bar-red" aria-hidden />
          <span className="tabular-nums" aria-label={`Recording, ${formatElapsed(rec.elapsedMs)}`}>
            {formatElapsed(rec.elapsedMs)}
          </span>
          <Wave level={rec.level} />
        </b>
        <small aria-live="polite">{summary.failed > 0 ? "Part of it wasn't sent" : kept ? "Recording, kept on this phone" : "Recording"}</small>
      </span>
    );
  }
  if (rec.phase === "stopping") return line("Saving the recording", rec.stopBlocked ? "Part of it wasn't sent" : null);
  if (meeting.stoppedByParticipant) return line("Not recorded", "Someone in the meeting stopped it");
  if (rec.phase === "transcribing") return line("Writing it down", waiting ? (offline ? "Kept on this phone until you're online" : "Sending the recording") : "The transcript comes next");
  if (rec.phase === "ready") return meeting.notesAt ? line("Notes written", "From the transcript") : line("No notes yet", "The transcript is ready");
  if (rec.phase === "failed") return line("No transcript", "It couldn't be written down");
  if (rec.phase === "interrupted") return line("Recording stopped", "Resume, or finish it here");
  if (!editable) return line("Not recorded yet", null);
  if (!rec.support.contentType) return line("Can't record here", "This browser can't record audio");
  return line("Ready to record", "Tell people before you start");
}

/** Six lines that stand as high as what is heard. */
function Wave({ level }: { level: number }) {
  const heard = Math.min(1, Math.max(0, level));
  return (
    <span className="meeting-bar-wave" aria-hidden>
      {[0.5, 0.9, 0.65, 1, 0.75, 0.45].map((part, i) => (
        <i key={i} style={{ height: `${Math.round(5 + 17 * part * heard)}px` }} />
      ))}
    </span>
  );
}

// --- Record, Stop and the status line ------------------------------------------

function RecordControls({
  rec,
  waiting,
  stopped,
  editable,
  shareTab,
  onShareTab,
  keepSlides,
  onKeepSlides,
  onStopSlides,
  checking,
  onRecord,
}: {
  rec: MeetingRecording;
  /** KG-10: the meeting has ops waiting on this device. */
  waiting: boolean;
  /** KW-2: someone in the meeting stopped its recording: it is not offered again. */
  stopped: boolean;
  editable: boolean;
  shareTab: boolean;
  onShareTab: (v: boolean) => void;
  /** KY-1: whether slides are to be kept; null where they are not offered. */
  keepSlides: boolean | null;
  onKeepSlides: (v: boolean) => void;
  onStopSlides: () => void;
  /** KW-3: the workspace's rules are being asked. */
  checking: boolean;
  onRecord: () => void;
}) {
  const summary = chunkSummary(rec.chunks);
  const failedSeqs = rec.chunks.filter((c) => c.status === "failed").map((c) => c.seq);

  if (rec.phase === "recording") {
    return (
      <>
        <span className="inline-flex items-center gap-2.5 text-[17px] font-bold">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#f0676d]" aria-hidden />
          <span className="tabular-nums">Recording {formatElapsed(rec.elapsedMs)}</span>
        </span>
        <LevelMeter level={rec.level} />
        <span className="text-sm text-muted-foreground" aria-live="polite">
          {uploadLine(summary, rec.hasTabAudio, rec.deferred, rec.support.native !== null)}
        </span>
        {rec.slides.kind !== "off" ? (
          <span className="inline-flex max-w-[380px] items-center gap-1 text-sm text-muted-foreground">
            <span role="status">{slidesLine(rec.slides)}</span>
            {rec.slides.kind === "on" ? (
              <Button size="sm" variant="quiet" onClick={onStopSlides}>
                Turn slides off
              </Button>
            ) : null}
          </span>
        ) : null}
        <Button className="ink-bar-action h-11 rounded-[14px] px-5 font-bold" onClick={() => void rec.stop()}>
          <span className="h-[11px] w-[11px] rounded-[3px] bg-destructive-strong" aria-hidden />
          Stop
        </Button>
        {failedSeqs.length > 0 ? (
          <Button size="sm" variant="quiet" onClick={() => failedSeqs.forEach((s) => rec.retryChunk(s))}>
            <RotateCw aria-hidden />
            Retry
          </Button>
        ) : null}
      </>
    );
  }

  if (rec.phase === "stopping") {
    if (rec.stopBlocked) {
      return (
        <>
          <span className="text-muted-foreground" role="status">
            {summary.failed === 1 ? "1 part didn't upload" : `${summary.failed} parts didn't upload`}
          </span>
          <Button size="sm" variant="secondary" onClick={() => void rec.retryFailed()}>
            <RotateCw aria-hidden />
            Retry
          </Button>
          <Button size="sm" variant="quiet" onClick={() => void rec.finishAnyway()}>
            Finish without them
          </Button>
        </>
      );
    }
    return (
      <span className="text-muted-foreground" role="status" aria-live="polite">
        Saving the recording…
      </span>
    );
  }

  if (stopped) {
    return (
      <span className="text-muted-foreground" role="status" aria-live="polite">
        Someone in the meeting stopped this recording
      </span>
    );
  }

  if (rec.phase === "transcribing") {
    return (
      <span className="text-muted-foreground" role="status" aria-live="polite">
        {!waiting
          ? "Transcribing…"
          : typeof navigator !== "undefined" && navigator.onLine === false
            ? "Offline — the recording is kept on this device; the transcript comes once you're back online"
            : "Sending the recording…"}
      </span>
    );
  }
  if (rec.phase === "ready") {
    return (
      <span className="text-muted-foreground" role="status" aria-live="polite">
        Transcript ready
      </span>
    );
  }
  if (rec.phase === "failed") {
    return (
      <span className="text-muted-foreground" role="status" aria-live="polite">
        Transcription failed
      </span>
    );
  }

  // idle or interrupted
  if (!editable) return null;
  if (!rec.support.contentType) {
    return <span className="text-muted-foreground">This browser can&apos;t record audio.</span>;
  }
  return (
    <>
      <Button className="ink-bar-action h-11 rounded-[14px] px-5 font-bold" onClick={onRecord} loading={rec.starting || checking}>
        <span className="h-[9px] w-[9px] rounded-full bg-destructive-strong" aria-hidden />
        {rec.phase === "interrupted" ? "Resume" : "Record"}
      </Button>
      {rec.phase === "interrupted" ? (
        <>
          <Button variant="quiet" className="h-11 rounded-[14px] px-3.5 font-semibold" onClick={() => void rec.stop()}>
            <Square aria-hidden />
            Stop
          </Button>
          <span className="text-muted-foreground">Recording was interrupted</span>
        </>
      ) : null}
      {rec.support.tabAudio ? (
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted-foreground touch:min-h-10">
          <input
            type="checkbox"
            checked={shareTab}
            onChange={(e) => onShareTab(e.target.checked)}
            className="h-4 w-4 accent-white touch:h-5 touch:w-5"
          />
          {rec.support.native ? "Include the call's audio" : "Share a tab's audio"}
        </label>
      ) : null}
      {rec.support.tabAudio && shareTab && keepSlides !== null ? (
        <label
          className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted-foreground touch:min-h-10"
          title="A picture of each slide in the shared tab or window, beside the transcript and for who reads it. Never of a whole screen."
        >
          <input
            type="checkbox"
            checked={keepSlides}
            onChange={(e) => onKeepSlides(e.target.checked)}
            className="h-4 w-4 accent-white touch:h-5 touch:w-5"
          />
          Keep its slides
        </label>
      ) : null}
      {rec.support.tabAudio ? null : (
        <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
          <Mic className="h-4 w-4" aria-hidden />
          Microphone
        </span>
      )}
    </>
  );
}

function uploadLine(
  s: { pending: number; uploaded: number; saved: number; failed: number },
  tab: boolean,
  deferred: boolean,
  native: boolean,
): string {
  const parts: string[] = [];
  if (tab) parts.push(native ? "Mic and call" : "Mic and tab");
  if (s.uploaded > 0) parts.push(s.uploaded === 1 ? "1 part saved" : `${s.uploaded} parts saved`);
  // KG-10: kept here until the network is back; the outbox sends them.
  if (s.saved > 0) parts.push(s.saved === 1 ? "1 part kept on this device" : `${s.saved} parts kept on this device`);
  else if (deferred) parts.push("Offline — keeping the recording on this device");
  if (s.pending > 0) parts.push(deferred ? "Saving…" : "Uploading…");
  if (s.failed > 0) parts.push(s.failed === 1 ? "1 part failed" : `${s.failed} parts failed`);
  return parts.join(" · ");
}

function LevelMeter({ level }: { level: number }) {
  return (
    <span className="inline-flex h-1.5 w-14 overflow-hidden rounded-full bg-selected" aria-hidden>
      <span
        className="h-full rounded-full bg-[var(--foreground)] opacity-60 transition-[width] duration-150"
        style={{ width: `${Math.round(Math.min(1, level) * 100)}%` }}
      />
    </span>
  );
}

/** In the top bar, beside the breadcrumb, for the whole recording. */
function RecordingIndicator({ elapsedMs, slides }: { elapsedMs: number; slides: boolean }) {
  return (
    <span
      className="ml-2 inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-xs font-medium text-destructive"
      role="status"
      aria-label={`Recording${slides ? " and keeping slides" : ""}, ${formatElapsed(elapsedMs)}`}
    >
      <span className="h-2 w-2 animate-pulse rounded-full bg-destructive" aria-hidden />
      {slides ? "Recording and keeping slides" : "Recording"}
      <span className="tabular-nums">{formatElapsed(elapsedMs)}</span>
    </span>
  );
}

// --- Consent ---------------------------------------------------------------------

function ConsentDialog({
  open,
  onOpenChange,
  onContinue,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onContinue: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideClose className="max-w-[380px]">
        <div className="space-y-1">
          <DialogTitle className="text-sm">Before you record</DialogTitle>
          <DialogDescription>Some places require everyone&apos;s consent to record. Ask before you start.</DialogDescription>
          <p className="text-xs text-muted-foreground">
            A recording of one microphone is kept until it has ended and its speakers are told apart, 24 hours at most.
            The sound of a call is deleted once it is written down.
          </p>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={onContinue}>Continue</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- Screen Recording (the desktop app on macOS, KG-11) --------------------------------

function ScreenRecordingDialog({
  open,
  onOpenChange,
  onContinue,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onContinue: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideClose className="max-w-[380px]">
        <div className="space-y-1">
          <DialogTitle className="text-sm">Hear the call</DialogTitle>
          <DialogDescription>{SCREEN_RECORDING_EXPLAINER}</DialogDescription>
          <p className="text-xs text-muted-foreground">
            Memorize records only audio, and only while you record. If you say no, it records your microphone.
          </p>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={onContinue}>Continue</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --- The template -------------------------------------------------------------------

/**
 * Which template Enhance follows (KG-8): Keeper's built-ins, then the
 * workspace's. A change is remembered on the meeting at once, so the next
 * visit (and another member) starts from it.
 */
function TemplatePicker({ orgId, meeting, value }: { orgId: string; meeting: PublicMeeting; value: string | undefined }) {
  const { client } = useSession();
  const { toast } = useToast();
  const setMeeting = useSetMeeting(orgId);
  const templates = useMeetingTemplates(orgId);
  const [saving, setSaving] = React.useState(false);

  if (!templates.data || value === undefined) return null;
  const list = templates.data;

  const choose = async (templateId: string) => {
    if (templateId === value) return;
    const previous = meeting;
    // Shown at once; put back if the server refuses.
    setMeeting({ ...meeting, templateId });
    setSaving(true);
    try {
      const res = await client.meetings.update(orgId, meeting.id, { templateId });
      setMeeting(res.meeting);
    } catch (err) {
      setMeeting(previous);
      const code = (err as { code?: string } | null)?.code;
      if (code === "unknown_template") void templates.refetch();
      toast(code === "unknown_template" ? "That template was deleted" : "Couldn't change the template");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Select value={value} onValueChange={(v) => void choose(v)} disabled={saving}>
      <SelectTrigger quiet aria-label="Template" className="max-w-[180px]">
        <span className="truncate">
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent align="end">
        {list.map((t) => (
          <SelectItem key={t.id} value={t.id}>
            {t.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// --- The language ------------------------------------------------------------------

/** Once the recording is over, a language would change nothing. */
function canSetLanguage(phase: MeetingRecording["phase"]): boolean {
  return phase === "idle" || phase === "recording" || phase === "interrupted";
}

/** The language this meeting is spoken in (KV-3), when it is not the member's default. */
function LanguagePicker({ orgId, meeting }: { orgId: string; meeting: PublicMeeting }) {
  const { client } = useSession();
  const { toast } = useToast();
  const setMeeting = useSetMeeting(orgId);
  const preferred = useMeetingPrefs(orgId).data?.prefs.language;
  const [saving, setSaving] = React.useState(false);

  const choose = async (value: string) => {
    const language = value === DETECT ? null : value;
    if (language === meeting.language) return;
    setMeeting({ ...meeting, language });
    setSaving(true);
    try {
      setMeeting((await client.meetings.update(orgId, meeting.id, { language })).meeting);
    } catch {
      setMeeting(meeting);
      toast("Couldn't change the language");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Select value={meeting.language ?? DETECT} onValueChange={(v) => void choose(v)} disabled={saving}>
      <SelectTrigger quiet aria-label="Meeting language" className="max-w-[180px]">
        <span className="truncate">
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent align="end" className="max-h-[320px]">
        <SelectItem value={DETECT}>{followLabel(preferred)}</SelectItem>
        {languageOptions().map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// --- Enhance ---------------------------------------------------------------------

function EnhanceButton({
  orgId,
  meeting,
  waiting,
  templateId,
  hasNotes,
  busyElsewhere,
  onEnhanced,
}: {
  orgId: string;
  meeting: PublicMeeting;
  /** KG-10: the meeting has ops waiting on this device (an Enhance then waits behind them). */
  waiting: boolean;
  /** The picker's template; undefined while the list loads (the server then uses the meeting's). */
  templateId: string | undefined;
  hasNotes: boolean;
  busyElsewhere: boolean;
  onEnhanced: () => Promise<void>;
}) {
  const { client } = useSession();
  const { user } = useFrame();
  const { toast } = useToast();
  const setMeeting = useSetMeeting(orgId);
  const [running, setRunning] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [problem, setProblem] = React.useState<{ text: string; retry: boolean } | null>(null);

  // KV-5: the notes may be writing themselves, in answer to Stop.
  const me = useQueryClient().getQueryData<AuthUser>(qk.profile())?.id;
  const autoEnhance = useMeetingPrefs(orgId).data?.prefs.autoEnhance;
  const runs = useQuery({
    queryKey: qk.enhanceRuns(orgId, meeting.id),
    queryFn: () => client.meetings.listEnhanceRuns(orgId, meeting.id),
    enabled: !waiting,
    retry: false,
    refetchInterval: (q) =>
      awaitsNotes(meeting, q.state.data?.runs[0], { id: me, autoEnhance }, Date.now()) ? WATCH_NOTES_EVERY_MS : false,
  });
  const latest = runs.data?.runs[0];
  const refetchRuns = runs.refetch;
  const writing = !running && latest?.state === "running";
  const wrote = React.useRef(onEnhanced);
  wrote.current = onEnhanced;
  // Notes that arrived since the page opened: pull the document, so they show.
  const known = React.useRef<string | null | undefined>(undefined);
  const loaded = runs.data !== undefined;
  const latestDone = latest?.state === "succeeded" ? latest.id : null;
  React.useEffect(() => {
    if (!loaded) return;
    if (known.current !== undefined && latestDone !== null && latestDone !== known.current) void wrote.current();
    known.current = latestDone;
  }, [loaded, latestDone]);
  const failed = problem === null && !running ? runProblem(latest) : null;

  const queued = hasPendingEnhance(outboxFor(orgId)?.waiting ?? [], meeting.id);

  /**
   * KG-10: offline, or with the meeting's ops still on this device, Enhance is
   * a `meeting.enhance` op behind them: it runs once Stop has landed and the
   * transcript is ready, and the outbox says how it went.
   */
  const queue = React.useCallback(async () => {
    const outbox = outboxFor(orgId);
    if (!outbox) return toast("Couldn't enhance the notes.");
    try {
      const op: { kind: "meeting.enhance"; id: string; pageId: string; templateId?: string } = {
        kind: "meeting.enhance",
        id: meeting.id,
        pageId: meeting.pageId,
      };
      if (templateId) op.templateId = templateId;
      await outbox.enqueue(op, { label: meeting.title });
      setMeeting(overlayMeeting(meeting, outbox.waiting, meeting.pageId) ?? meeting);
      toast("Enhance will run once you're back online and the transcript is ready");
    } catch {
      toast("Couldn't enhance the notes.");
    }
  }, [meeting, orgId, setMeeting, templateId, toast]);

  const run = React.useCallback(
    async (confirmReplace: boolean) => {
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      if (!confirmReplace && (waiting || offline)) {
        await queue();
        return;
      }
      setRunning(true);
      setProblem(null);
      try {
        const body: { confirm?: boolean; templateId?: string; day?: string; names?: string[] } = {};
        if (confirmReplace) body.confirm = true;
        // KG-27: the member's day and name, so the action items naming them
        // become their to-dos for today.
        body.day = localDay(new Date());
        if (user?.displayName) body.names = [user.displayName];
        if (templateId) body.templateId = templateId;
        const res = await client.meetings.enhance(orgId, meeting.id, body);
        setMeeting(res.meeting);
        await onEnhanced();
        toast("Enhanced notes added");
      } catch (err) {
        const outcome = enhanceOutcome(err);
        if (outcome.kind === "confirm") setConfirm(true);
        // What a retry cannot fix is said once; what it may fix stays, with Retry.
        else if (!outcome.retry) toast(outcome.text);
        else setProblem({ text: outcome.text, retry: true });
      } finally {
        setRunning(false);
        void refetchRuns();
      }
    },
    [client, meeting.id, onEnhanced, refetchRuns, orgId, queue, setMeeting, templateId, toast, user?.displayName, waiting],
  );

  // KZ-21: a phone says what it does; the bar has the room of one button.
  const first = usePhone() && !meeting.notesAt;
  const enabled = canEnhance(meeting.state, hasNotes, waiting) && !busyElsewhere && !queued && !writing;

  return (
    <>
      {problem ? (
        <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground" role="alert">
          <span className="truncate">{problem.text}</span>
          <Button size="sm" variant="quiet" onClick={() => void run(false)}>
            <RotateCw aria-hidden />
            Retry
          </Button>
        </span>
      ) : null}
      {running ? (
        <span className="sr-only" role="status" aria-live="polite">
          Enhancing the notes
        </span>
      ) : null}
      {failed ? (
        <span className="min-w-0 truncate text-muted-foreground" role="status" title={failed}>
          {failed}
        </span>
      ) : null}
      <Button
        className="meeting-bar-enhance ink-bar-action h-11 rounded-[14px] px-5 font-bold"
        disabled={!enabled}
        loading={running || writing}
        onClick={() => void run(false)}
        title={enabled ? undefined : enhanceHint(meeting, hasNotes, busyElsewhere)}
      >
        <Sparkles aria-hidden />
        {writing ? "Writing notes…" : running ? "Enhancing…" : queued ? "Enhance queued" : first ? "Write the notes" : "Enhance"}
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="You edited the enhanced notes. Replace them?"
        description="Your own notes above them are kept."
        confirmLabel="Replace"
        onConfirm={() => run(true)}
      />
    </>
  );
}

function enhanceHint(meeting: PublicMeeting, hasNotes: boolean, busy: boolean): string {
  if (busy || meeting.state === "recording") return "Stop the recording first";
  if (meeting.state === "transcribing") return "Waiting for the transcript";
  if (!hasNotes) return "Write some notes or record the meeting first";
  return "";
}

// --- The transcript ---------------------------------------------------------------

export function TranscriptPanel({
  orgId,
  meeting,
  live,
  jump,
  editable,
  onClose,
}: {
  orgId: string;
  meeting: PublicMeeting;
  /** KV-4: whether to offer naming a speaker and deleting; the server decides. */
  editable: boolean;
  /** The page's live transcript (KG-7). */
  live: LiveTranscriptStore;
  /** KG-26: a moment a link in the notes asked for; `at` makes each click new. */
  jump?: { ms: number; at: number } | null;
  onClose: () => void;
}) {
  const snap = useLiveSnapshot(live);
  // KG-7: a meeting recording elsewhere (another tab or device, or this tab
  // before Resume) is watched live; while no socket is live, the stored
  // transcript is asked for every 5 s instead.
  // KG-10: a meeting whose ops wait on this device is recorded here, not
  // elsewhere: nothing to watch; and one the server does not know yet has no
  // transcript to ask for.
  const waiting = useMeetingWaiting(orgId, meeting.id);
  // KW-4: the workspace may keep it to who made or recorded the meeting.
  const shared = meeting.transcriptShared !== false;
  const qc = useQueryClient();
  useLiveViewer(orgId, meeting.id, meeting.state, live, snap.recordingHere || waiting.pending || !shared, () => void qc.invalidateQueries({ queryKey: qk.meetingByPage(orgId, meeting.pageId) }));
  const watching = meeting.state === "recording" && !snap.recordingHere && !waiting.pending;
  const t = useTranscript(orgId, meeting.id, waiting.created && shared, watching && snap.status !== "live" ? 5_000 : false);
  // The meeting moved on (another tab stopped it, the transcript finished): ask again.
  const reload = React.useRef(t.reload);
  reload.current = t.reload;
  const seenState = React.useRef(meeting.state);
  React.useEffect(() => {
    if (seenState.current === meeting.state) return;
    seenState.current = meeting.state;
    reload.current();
  }, [meeting.state]);
  // KV-8: once the speakers are told apart the transcript is a new one: ask for it.
  const separating = meeting.separatingSpeakers ?? false;
  const wasSeparating = React.useRef(separating);
  React.useEffect(() => {
    if (wasSeparating.current && !separating) reload.current();
    wasSeparating.current = separating;
  }, [separating]);
  // A finished meeting's stored transcript has all that was heard live, and may
  // be written anew: what this tab heard would stand beside it.
  const stored = meeting.state === "ready" && !snap.recordingHere && t.segments.length > 0;
  React.useEffect(() => {
    if (stored) live.clearSegments();
  }, [stored, live]);
  // Offline, a failed load is not an error to retry: it says so, and loads
  // again by itself once the browser is back online.
  const online = useBrowserOnline();
  const wasOnline = React.useRef(online);
  React.useEffect(() => {
    if (online && !wasOnline.current && t.error) reload.current();
    wasOnline.current = online;
  }, [online, t.error]);

  // KV-2: "Me" is whoever recorded; for a meeting older than KV-3, which does
  // not say, whoever made it.
  const mine = useQueryClient().getQueryData<AuthUser>(qk.profile())?.id === (meeting.recordedBy ?? meeting.createdBy);
  const nameOf = (speaker: string) => transcriptSpeaker(speaker, mine, t.speakers);

  // The stored transcript and the live segments, one per seq, in time order.
  // KW-4: what this tab loaded before the workspace kept it to others goes too; what it records itself does not.
  const visible = shared || snap.recordingHere;
  const segments = React.useMemo(() => (visible ? mergeTranscript(t.segments, snap.segments) : []), [visible, t.segments, snap.segments]);
  // KV-7: an imported text may not say when.
  const timed = hasTimes(segments);
  // KY-1: what was shown, for who reads the transcript.
  const slides = useSnapshots(orgId, meeting.id, waiting.created && shared, meeting.state === "recording");
  const rows = React.useMemo(() => withSlides(segments, slides, t.hasMore), [segments, slides, t.hasMore]);
  const search = useTranscriptSearch(segments, t.hasMore ? t.loadAll : null);
  const { matches, current } = search;
  React.useEffect(() => {
    if (!current) return;
    stick.current = false;
    scroller.current?.querySelector(`[data-seq="${current.seq}"]`)?.scrollIntoView({ block: "center" });
    // To the match once: new live segments make the same match anew.
  }, [current?.seq, current?.start]);
  const deleted = meeting.transcriptDeletedAt ?? null;
  // The delete button goes with the transcript: focus moves to what is left.
  const closeButton = React.useRef<HTMLButtonElement>(null);
  const gone = deleted !== null && segments.length === 0;
  const wasGone = React.useRef(gone);
  React.useEffect(() => {
    if (gone && !wasGone.current) window.setTimeout(() => closeButton.current?.focus(), 50);
    wasGone.current = gone;
  }, [gone]);
  const deletes = segments.length > 0 ? deletesLine(meeting.transcriptDeletesAt, Date.now()) : null;
  const capturing = snap.recordingHere || meeting.state === "recording";
  const status = capturing ? liveStatusLine(snap) : null;

  // KG-26: show and mark the line a time in the notes points at.
  const [marked, setMarked] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!jump || segments.length === 0) return;
    const seq = segmentAt(segments, jump.ms);
    if (seq === null) return;
    setMarked(seq);
    stick.current = false;
    scroller.current?.querySelector(`[data-seq="${seq}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    const timer = window.setTimeout(() => setMarked(null), 2600);
    return () => window.clearTimeout(timer);
    // Once per click (and again when the segments first arrive for it).
  }, [jump, segments.length > 0]);

  // Follow new segments, unless the reader scrolled up.
  const scroller = React.useRef<HTMLDivElement>(null);
  const stick = React.useRef(true);
  const onScroll = React.useCallback(() => {
    if (scroller.current) stick.current = isNearBottom(scroller.current);
  }, []);
  // KZ-21: on a phone it is in the page, under its tabs, and the page scrolls.
  const phone = usePhone();
  React.useEffect(() => {
    const main = phone ? scroller.current?.closest("main") : null;
    if (!main) return;
    const moved = () => {
      stick.current = isNearBottom(main);
    };
    main.addEventListener("scroll", moved, { passive: true });
    return () => main.removeEventListener("scroll", moved);
  }, [phone]);
  React.useLayoutEffect(() => {
    const el = phone ? (scroller.current?.closest("main") ?? null) : scroller.current;
    if (el && stick.current && capturing) el.scrollTop = el.scrollHeight;
  }, [rows.length, capturing, phone]);

  let body: React.ReactNode;
  if (!visible) body = <p className="px-6 py-4 text-muted-foreground">{TRANSCRIPT_PRIVATE}</p>;
  else if (t.loading && segments.length === 0) {
    body = (
      <div aria-busy className="space-y-3 p-4">
        <Skeleton className="h-3 w-[80%]" />
        <Skeleton className="h-3 w-[65%]" />
        <Skeleton className="h-3 w-[72%]" />
      </div>
    );
  } else if (t.error && segments.length === 0 && !online) {
    body = (
      <p className="px-6 py-4 text-[15px] text-faint" role="status">
        You&apos;re offline. The transcript comes once you&apos;re back online.
      </p>
    );
  } else if (t.error && segments.length === 0) {
    body = (
      <div className="flex items-center gap-2 px-6 py-4 text-[15px] text-faint">
        Couldn&apos;t load the transcript.
        <Button size="sm" variant="secondary" onClick={t.reload}>
          Retry
        </Button>
      </div>
    );
  } else if (segments.length === 0) {
    body = (
      <p className="px-6 py-4 text-[15px] text-faint">
        {waiting.pending && !snap.recordingHere
          ? "The transcript is made once the recording reaches the server"
          : deleted
            ? `This transcript was deleted on ${new Date(deleted).toLocaleDateString()}. The notes are still on the page.`
            : emptyLine(meeting.state, capturing, snap.status === "live")}
      </p>
    );
  } else {
    body = (
      <ol className="space-y-5 px-6 pb-[calc(env(safe-area-inset-bottom)+20px)] pt-2 text-[15.5px] leading-normal">
        {rows.map((row) => {
          if (row.kind === "slide") return <SlideCard key={row.slide.id} orgId={orgId} meetingId={meeting.id} slide={row.slide} editable={editable} />;
          const s = row.segment;
          return (
          <li
            key={s.seq}
            data-seq={s.seq}
            className={cn("-mx-2 rounded-lg px-2 transition-colors duration-700", marked === s.seq && "bg-[var(--ink-mark)]")}
          >
            <div className="transcript-who mb-0.5 flex items-baseline gap-2.5 text-sm">
              {phone && s.speaker ? <Letter name={nameOf(s.speaker)} size={26} /> : null}
              {s.speaker ? (
                editable && !capturing && SPEAKER_KEY_PATTERN.test(s.speaker) ? (
                  <SpeakerName orgId={orgId} meeting={meeting} speaker={s.speaker} label={nameOf(s.speaker)} names={t.speakers} />
                ) : (
                  <span className="font-bold text-foreground">{nameOf(s.speaker)}</span>
                )
              ) : null}
              {timed ? <span className="tabular-nums text-muted-foreground">{formatStamp(s.startMs)}</span> : null}
            </div>
            <p className="text-foreground">
              {search.open && matches.length > 0
                ? markText(s.text, matches.filter((m) => m.seq === s.seq), current).map((piece, i) =>
                    piece.mark === "none" ? (
                      piece.text
                    ) : (
                      <mark key={i} className={piece.mark === "current" ? "rounded-sm bg-primary text-primary-foreground" : "rounded-sm bg-[var(--ink-mark)] text-foreground"}>
                        {piece.text}
                      </mark>
                    ),
                  )
                : s.text}
            </p>
          </li>
          );
        })}
        {visible && t.hasMore ? (
          <li>
            <Button size="sm" variant="quiet" onClick={t.loadMore} loading={t.loadingMore}>
              Load more
            </Button>
          </li>
        ) : null}
      </ol>
    );
  }

  // Slides stand by themselves where nothing was said, or not yet written down.
  if (visible && segments.length === 0 && slides.length > 0) {
    body = (
      <>
        {body}
        <ol className="space-y-5 px-6 pb-[calc(env(safe-area-inset-bottom)+20px)] pt-2">
          {slides.map((slide) => (
            <SlideCard key={slide.id} orgId={orgId} meetingId={meeting.id} slide={slide} editable={editable} />
          ))}
        </ol>
      </>
    );
  }

  return (
    <aside
      aria-label="Transcript"
      className="app-transcript flex flex-col bg-background"
    >
      <div className="transcript-head flex h-14 shrink-0 items-center gap-2.5 pl-6 pr-3">
        <h2 className="shrink-0 text-lg font-bold max-md:sr-only">Transcript</h2>
        {status ? <LiveStatus text={status.text} tone={status.tone} /> : null}
        <div className="ml-auto flex shrink-0 items-center">
          {segments.length > 0 ? (
            <>
              <Button size="icon" variant="quiet" aria-label="Search the transcript" aria-expanded={search.open} onClick={search.toggle}>
                <Search aria-hidden />
              </Button>
              <CopyTranscript load={t.loadAll} live={snap.segments} nameOf={nameOf} />
              {editable && !capturing && (meeting.state === "ready" || meeting.state === "failed") ? (
                <DeleteTranscript orgId={orgId} meeting={meeting} onDeleted={() => live.clearSegments()} />
              ) : null}
            </>
          ) : null}
          <Button ref={closeButton} size="icon" variant="quiet" aria-label="Close transcript" onClick={onClose} className="max-md:hidden">
            <X aria-hidden />
          </Button>
        </div>
      </div>
      {search.open && segments.length > 0 ? <TranscriptSearchBar search={search} /> : null}
      {separating && segments.length > 0 ? (
        <p className="px-6 pb-2 text-sm text-muted-foreground" role="status">
          Telling the speakers apart…
        </p>
      ) : null}
      {meetNamesLine(snap.meetNames) ? (
        <p className="px-6 pb-2 text-sm text-muted-foreground" role="status">
          {meetNamesLine(snap.meetNames)}
        </p>
      ) : null}
      {deletes ? <p className="px-6 pb-2 text-sm text-muted-foreground">{deletes}</p> : null}
      <div ref={scroller} onScroll={onScroll} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-live={capturing ? "polite" : "off"}>
        {body}
      </div>
    </aside>
  );
}

// --- Using the transcript (KV-4) ----------------------------------------------------

interface TranscriptSearch {
  open: boolean;
  toggle(): void;
  query: string;
  setQuery(query: string): void;
  matches: TranscriptMatch[];
  /** The match the reader is on. */
  current: TranscriptMatch | undefined;
  index: number;
  step(by: 1 | -1): void;
  rest: "here" | "loading" | "failed";
  loadRest: () => void;
}

/** `loadAll` while part of the transcript is not loaded: opening the search loads it, so nothing is missed. */
function useTranscriptSearch(segments: readonly TranscriptSegment[], loadAll: (() => Promise<unknown>) | null): TranscriptSearch {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [at, setAt] = React.useState(0);
  // Whether the rest of a long transcript is here yet: "No matches" waits for it.
  const [rest, setRest] = React.useState<"here" | "loading" | "failed">("here");
  const loadRest = () => {
    if (!loadAll) return;
    setRest("loading");
    loadAll().then(
      () => setRest("here"),
      () => setRest("failed"),
    );
  };
  const matches = React.useMemo(() => (open ? findInTranscript(segments, query) : []), [open, segments, query]);
  const index = matches.length === 0 ? 0 : Math.min(at, matches.length - 1);
  return {
    open,
    toggle: () => {
      if (!open) loadRest();
      setOpen(!open);
      setAt(0);
    },
    query,
    setQuery: (next) => {
      setQuery(next);
      setAt(0);
    },
    matches,
    current: matches[index],
    index,
    step: (by) => setAt(stepMatch(index, matches.length, by)),
    rest,
    loadRest,
  };
}

function TranscriptSearchBar({ search }: { search: TranscriptSearch }) {
  const { query, matches, index, step, rest } = search;
  const none = query.trim().length > 0 && matches.length === 0;
  return (
    <div className="flex items-center gap-1 px-6 pb-2 pr-3" role="search">
      <Input
        autoFocus
        type="search"
        value={query}
        onChange={(e) => search.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            search.toggle();
          }
        }}
        placeholder="Find in transcript"
        aria-label="Find in transcript"
        className="min-w-0 flex-1"
      />
      <span className="shrink-0 px-1 text-sm tabular-nums text-muted-foreground" role="status">
        {none ? (rest === "loading" ? "Searching…" : rest === "failed" ? "" : "No matches") : matches.length > 0 ? `${index + 1} of ${matches.length}` : ""}
      </span>
      {rest === "failed" ? (
        <Button size="sm" variant="quiet" onClick={search.loadRest}>
          Couldn&apos;t load all of it. Retry
        </Button>
      ) : null}
      <Button size="icon" variant="quiet" aria-label="Previous match" disabled={matches.length === 0} onClick={() => step(-1)}>
        <ChevronUp aria-hidden />
      </Button>
      <Button size="icon" variant="quiet" aria-label="Next match" disabled={matches.length === 0} onClick={() => step(1)}>
        <ChevronDown aria-hidden />
      </Button>
    </div>
  );
}

/** Copies all of it, loaded or not, with who spoke and when. */
function CopyTranscript({
  load,
  live,
  nameOf,
}: {
  load: () => Promise<TranscriptSegment[]>;
  live: readonly TranscriptSegment[];
  nameOf: (speaker: string) => string;
}) {
  const { toast } = useToast();
  const [copying, setCopying] = React.useState(false);
  const copy = async () => {
    setCopying(true);
    try {
      await navigator.clipboard.writeText(transcriptText(mergeTranscript(await load(), live), nameOf));
      toast("Transcript copied");
    } catch {
      toast("Couldn't copy the transcript");
    } finally {
      setCopying(false);
    }
  };
  return (
    <Button size="icon" variant="quiet" aria-label="Copy the transcript" loading={copying} onClick={() => void copy()}>
      <Copy aria-hidden />
    </Button>
  );
}

function DeleteTranscript({ orgId, meeting, onDeleted }: { orgId: string; meeting: PublicMeeting; onDeleted: () => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const setMeeting = useSetMeeting(orgId);
  const [asking, setAsking] = React.useState(false);
  const remove = async () => {
    try {
      const res = await client.meetings.deleteTranscript(orgId, meeting.id);
      onDeleted();
      setMeeting(res.meeting);
      await Promise.all([qc.resetQueries({ queryKey: qk.transcript(orgId, meeting.id) }), qc.resetQueries({ queryKey: qk.snapshots(orgId, meeting.id) })]);
    } catch {
      toast("Couldn't delete the transcript");
    }
  };
  return (
    <>
      <Button size="icon" variant="quiet" aria-label="Delete the transcript" onClick={() => setAsking(true)}>
        <Trash2 aria-hidden />
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Delete this transcript?"
        description="It is deleted for everyone and can't be brought back, and so are the slides kept with it, also those in the notes. The page and the rest of its notes stay."
        confirmLabel="Delete"
        onConfirm={remove}
      />
    </>
  );
}

/** A speaker's name over their words; choosing it renames them in the whole transcript. */
function SpeakerName({
  orgId,
  meeting,
  speaker,
  label,
  names,
}: {
  orgId: string;
  meeting: PublicMeeting;
  speaker: string;
  label: string;
  names: readonly TranscriptSpeaker[];
}) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const named = names.find((n) => n.key === speaker)?.name ?? "";
  const [draft, setDraft] = React.useState(named);
  const id = React.useId();
  // The event is the maker's own: to anyone else it is null, and nothing is suggested.
  const suggestions = nameSuggestions(meeting.calendarEvent, names.map((n) => n.name));

  const save = async (name: string | null) => {
    setSaving(true);
    try {
      const { speakers } = await client.meetings.nameSpeaker(orgId, meeting.id, speaker, name);
      qc.setQueryData<InfiniteData<GetTranscriptResponse, string | undefined>>(qk.transcript(orgId, meeting.id), (data) =>
        data ? { ...data, pages: data.pages.map((page) => ({ ...page, speakers })) } : data,
      );
      setOpen(false);
    } catch {
      toast("Couldn't rename the speaker");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(named);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Rename ${label}`}
          className="rounded-sm font-bold text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent sheet align="start" className="w-[260px] p-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const name = draft.trim();
            if (name !== named) void save(name.length > 0 ? name : null);
            else setOpen(false);
          }}
        >
          <label htmlFor={id} className="block text-xs font-medium text-muted-foreground">
            Name in the whole transcript
          </label>
          <div className="mt-1.5 flex gap-1.5">
            <Input id={id} value={draft} maxLength={SPEAKER_NAME_MAX_LENGTH} onChange={(e) => setDraft(e.target.value)} placeholder={label} className="min-w-0 flex-1" />
            <Button size="sm" type="submit" loading={saving}>
              Save
            </Button>
          </div>
        </form>
        {suggestions.length > 0 ? (
          <ul className="scrollbar-thin mt-2 max-h-[180px] space-y-0.5 overflow-y-auto" aria-label="People on the calendar event">
            {suggestions.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void save(name.slice(0, SPEAKER_NAME_MAX_LENGTH))}
                  className="w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-selected focus-visible:bg-selected focus-visible:outline-none"
                >
                  {name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Whether the browser says it is online (true on the server). */
function useBrowserOnline(): boolean {
  return React.useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine !== false,
    () => true,
  );
}

/** Live, Connecting…, Reconnecting…, Offline — beside the panel's title. */
function LiveStatus({ text, tone }: { text: string; tone: "live" | "wait" | "off" }) {
  return (
    <span
      role="status"
      title={text}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-sm",
        tone === "live" ? "font-bold text-destructive-strong" : "text-muted-foreground",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "h-2 w-2 shrink-0 rounded-full",
          tone === "live" && "animate-pulse bg-destructive-strong",
          tone === "wait" && "bg-[var(--muted-foreground)] opacity-60",
          tone === "off" && "border border-[var(--muted-foreground)] opacity-60",
        )}
      />
      <span className="truncate">{text}</span>
    </span>
  );
}

function emptyLine(state: PublicMeeting["state"], capturing: boolean, live: boolean): string {
  if (capturing && live) return "Listening… the transcript appears as people speak";
  switch (state) {
    case "idle":
      return "Record the meeting to get a transcript";
    case "recording":
      return "The transcript appears after Stop";
    case "transcribing":
      return "Transcribing…";
    case "failed":
      return "Transcription failed";
    case "ready":
      return "Nothing was said";
  }
}
