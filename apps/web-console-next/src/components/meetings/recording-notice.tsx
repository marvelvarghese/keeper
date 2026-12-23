"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Check, Copy, X } from "lucide-react";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { appName } from "@/lib/app-config";
import { cn } from "@/lib/cn";
import { isCall, noticeText, offersNotice, withOthers } from "@/lib/meetings/notice";
import { meetNoticeText, postInMeet } from "@/lib/meetings/meet-notice";
import { useMeetingPrefs } from "./use-meeting-prefs";
import { useParticipantLink } from "./use-participant-link";

/**
 * KW-1: while recording with others, a text to paste for them. It stays after
 * Copy, for whoever joins late, until it is closed or the recording ends.
 */
export function RecordingNotice({
  orgId,
  meeting,
  hearsCall,
  slides,
  covered,
}: {
  orgId: string;
  meeting: PublicMeeting;
  hearsCall: boolean;
  /** KY-1: slides are kept: the notice says so. */
  slides: boolean;
  /** The transcript is open, which on a phone lies over the page. */
  covered: boolean;
}) {
  const { user } = useFrame();
  const { toast } = useToast();
  const prefs = useMeetingPrefs(orgId);
  const [closed, setClosed] = React.useState(false);
  // The text copied, so a link that comes later is offered to be copied again.
  const [copiedText, setCopied] = React.useState<string | null>(null);

  const call = hearsCall || isCall(meeting.pageId);
  const others = withOthers({
    // KY-1: a shared window may be a call without its sound.
    call: call || slides,
    attendees: meeting.calendarEvent?.attendees ?? [],
    myEmail: user?.email,
  });
  const offered = !closed && !prefs.isLoading && offersNotice(prefs.data, others);
  const link = useParticipantLink(orgId, meeting.id, offered);

  const text = noticeText({
    workspace: prefs.data?.workspace?.noticeText,
    own: prefs.data?.prefs.noticeText,
    languages: [meeting.language, prefs.data?.prefs.language, navigator.language],
    app: appName(),
    link: link.url,
    slides,
  });
  // KW-6: once a recording, with its link when it has one. Only of a call: a
  // meeting in a room is no business of whoever is in the call that is open.
  const [inMeet, setInMeet] = React.useState<{ busy: boolean; says: string } | null>(null);
  const handed = React.useRef<string | null>(null);
  const ready = offered && call && link.settled;
  React.useEffect(() => {
    if (!ready || handed.current === meeting.id) return;
    handed.current = meeting.id;
    void postInMeet(window, { meetingId: meeting.id, text }, () => setInMeet({ busy: true, says: "Posting it in the Google Meet chat…" })).then((outcome) =>
      setInMeet(outcome && { busy: false, says: meetNoticeText(outcome) }),
    );
  }, [ready, meeting.id, text]);
  if (!offered) return null;

  const copied = copiedText === text;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch {
      toast("Couldn't copy the notice");
    }
  };

  const card = (place: string) => (
    <section aria-label="Notice for the others" className={cn("rounded-lg bg-popover p-3 text-popover-foreground shadow-float", place)}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium">Let the others know</p>
        <Button size="icon" variant="quiet" aria-label="Close" onClick={() => setClosed(true)}>
          <X aria-hidden />
        </Button>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground" dir="auto">
        {text}
      </p>
      {inMeet ? (
        <p className="mt-2 text-sm" aria-busy={inMeet.busy}>
          {inMeet.says}
        </p>
      ) : null}
      <Button size="sm" variant="secondary" className="mt-2.5" loading={link.loading} onClick={() => void copy()}>
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? "Copied" : "Copy"}
      </Button>
      <span className="sr-only" role="status">
        {copied ? "Notice copied" : (inMeet?.says ?? "")}
      </span>
    </section>
  );
  return (
    <>
      {card(cn("mx-auto mb-3 w-full max-w-[460px]", covered && "max-sm:hidden"))}
      {covered ? createPortal(card("fixed inset-x-4 bottom-[max(16px,env(safe-area-inset-bottom))] z-40 sm:hidden"), document.body) : null}
    </>
  );
}
