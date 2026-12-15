"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { attendeeSummary, dayWindow, eventForCall } from "@/lib/calendar";
import { callPromptDone, readCallPrompt } from "@/lib/desktop";
import { readLastWorkspaceSlug } from "@/lib/local-state";
import { quickNoteWorkspace } from "@/lib/quick-note";
import { useSession } from "@/lib/session";
import { useProfile, useWorkspaces } from "@/lib/use-account";

/** How long the prompt waits for the calendar before it shows what it has. */
const CALENDAR_WAIT_MS = 3000;
/** With "Record calls automatically", how long the member has to say no. */
const AUTO_RECORD_MS = 5000;

/**
 * The desktop app's corner prompt (keeper-meetings KG-20): a call was
 * noticed. It names the calendar meeting on now, if the member connected a
 * calendar, and answers with an address the shell intercepts — Record (the
 * main window then makes the meeting and records) or Not now. Signed out,
 * it can only say so.
 */
export function CallPromptScreen() {
  const { client, token } = useSession();
  const signedIn = Boolean(token);
  const workspaces = useWorkspaces(signedIn);
  const profile = useProfile(signedIn);
  const [{ app, auto }] = React.useState(() =>
    typeof window === "undefined" ? { app: "A call", auto: false } : readCallPrompt(window.location.search),
  );
  const [now] = React.useState(() => new Date());
  const [waited, setWaited] = React.useState(false);
  React.useEffect(() => {
    const t = window.setTimeout(() => setWaited(true), CALENDAR_WAIT_MS);
    return () => window.clearTimeout(t);
  }, []);

  const workspace = workspaces.data
    ? quickNoteWorkspace(workspaces.data, readLastWorkspaceSlug(), profile.data?.lastOrgSlug ?? null)
    : null;
  const orgId = workspace?.id ?? null;
  const events = useQuery({
    queryKey: ["call-prompt", orgId, "events"],
    queryFn: () => client.integrations.calendar.events(orgId!, dayWindow(now)),
    enabled: orgId !== null,
    retry: false,
    staleTime: 60_000,
  });
  const event = eventForCall(events.data?.events ?? [], now);
  const settled = events.isSuccess || events.isError || waited || !signedIn;

  const answer = React.useCallback(
    (record: boolean) => {
      window.location.replace(callPromptDone(record ? { action: "record", event: event?.key ?? null } : { action: "dismiss" }));
    },
    [event],
  );

  // "Record calls automatically": a moment to say no, then record.
  const [countdown, setCountdown] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!auto || !signedIn || !settled) return;
    const end = Date.now() + AUTO_RECORD_MS;
    setCountdown(Math.ceil(AUTO_RECORD_MS / 1000));
    const timer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setCountdown(left);
      if (left === 0) {
        window.clearInterval(timer);
        answer(true);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [auto, signedIn, settled, answer]);

  if (!signedIn) {
    return (
      <PromptFrame
        title={`${app.charAt(0).toUpperCase()}${app.slice(1)} started`}
        detail="Open Memorize and sign in to take notes on your calls."
      >
        <Button size="sm" variant="secondary" onClick={() => answer(false)}>
          Close
        </Button>
      </PromptFrame>
    );
  }

  const named = `${app.charAt(0).toUpperCase()}${app.slice(1)}`;
  const title = event ? event.title : `${named} started`;
  const detail = event ? `${app} · ${attendeeSummary(event)}` : "Take notes and record this call?";
  return (
    <PromptFrame title={title} detail={detail}>
      <Button size="sm" loading={!settled} onClick={() => answer(true)}>
        {countdown !== null ? `Recording in ${countdown}…` : "Take notes and record"}
      </Button>
      <Button size="sm" variant="quiet" onClick={() => answer(false)}>
        Not now
      </Button>
    </PromptFrame>
  );
}

function PromptFrame({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <main
      aria-label="Call noticed"
      className="flex h-dvh select-none flex-col justify-between overflow-hidden border bg-popover p-4 text-popover-foreground"
    >
      <div className="flex items-start gap-3">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-destructive" aria-hidden />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{title}</p>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{detail}</p>
        </div>
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </main>
  );
}
