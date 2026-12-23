"use client";

import * as React from "react";
import type { ChatDepth } from "@saas/contracts/chat";
import type { TranscriptSharing } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { useMeetingPrefs, useUpdateMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { HIDE_NUMBERS_HELP, SHARING_OPTIONS } from "@/lib/meetings/workspace-choices";
import { Field } from "./field";
import { WorkspaceNoticeSettings } from "./recording-notice";
import { RetentionField } from "./retention-field";
import { Toggle } from "./toggle";

/** KW-4: what AI may do and what is kept, for everyone's meetings. Each says what it does not reach (KW-B). */
export function WorkspaceChoices() {
  const { workspace } = useFrame();
  const prefs = useMeetingPrefs(workspace.id);
  const update = useUpdateMeetingPrefs(workspace.id);
  const chosen = prefs.data?.workspace;

  if (prefs.isLoading) return <Skeleton className="h-40 w-full" aria-busy />;
  if (!chosen)
    return (
      <div>
        <p className="text-muted-foreground">Couldn&apos;t load what the workspace chose.</p>
        <Button variant="secondary" className="mt-3" onClick={() => void prefs.refetch()}>
          Try again
        </Button>
      </div>
    );
  const busy = update.isPending;

  return (
    <>
      <div>
        <h3 className="text-sm font-medium">What AI may do</h3>
        <div className="mt-1">
          <Toggle
            label="Write notes"
            hint="Enhance, notes that write themselves after a meeting, the points before one, and the written day on Home. Off stops them for everyone at once. Notes already written stay, and recordings are still transcribed."
            checked={chosen.aiNotes !== false}
            disabled={busy}
            onChange={(workspaceAiNotes) => update.mutate({ workspaceAiNotes })}
          />
          <Toggle
            label="Answer questions about meetings"
            hint="Off stops new answers. It doesn't reach AI tools people connect themselves: those are under Agents."
            checked={chosen.aiChat !== false}
            disabled={busy}
            onChange={(workspaceAiChat) => update.mutate({ workspaceAiChat })}
          />
        </div>
        {chosen.aiChat !== false && chosen.chatDepth !== undefined ? (
          <div className="mt-3">
            <Field label="How long the chat thinks">
              <Select value={chosen.chatDepth ?? "each"} disabled={busy} onValueChange={(v) => update.mutate({ workspaceChatDepth: v === "each" ? null : (v as ChatDepth) })}>
                <SelectTrigger className="w-full max-w-[420px]" aria-label="How long the chat thinks">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="each">Each member chooses</SelectItem>
                  <SelectItem value="fast">Always Fast</SelectItem>
                  <SelectItem value="deep">Always Deep</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
        ) : null}
      </div>

      <div className="space-y-6">
        <h3 className="text-sm font-medium">What is kept, and for whom</h3>
        <Field label="Who reads a transcript">
          <Select value={chosen.transcriptSharing ?? "page"} disabled={busy} onValueChange={(v) => update.mutate({ workspaceTranscriptSharing: v as TranscriptSharing })}>
            <SelectTrigger className="w-full max-w-[420px]" aria-label="Who reads a transcript">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SHARING_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Notes and chat answers already written are not changed, also where they quote a transcript. Notes on the page are read by everyone who can open it,
            and text someone has copied is out of reach.
          </p>
        </Field>
        <Field label="Slides">
          <Toggle
            label="Let members keep the slides of a shared tab or window"
            hint="While they record, and only when they ask for it: a picture of each slide, never of a whole screen. Slides are for whoever can open the meeting's page, or for whoever reads its transcript when that is fewer, and are deleted with the transcript, also from the notes. AI may put some in the notes it writes: those are for everyone who can open the page. Off stops new ones and their use by AI at once; those already kept stay."
            checked={chosen.snapshots !== false}
            disabled={busy}
            onChange={(workspaceSnapshots) => update.mutate({ workspaceSnapshots })}
          />
        </Field>
        <Field label="Numbers in transcripts">
          <Toggle
            label="Hide card, bank and ID numbers for everyone"
            hint={HIDE_NUMBERS_HELP}
            checked={chosen.hideNumbers === true}
            disabled={busy}
            onChange={(workspaceHideNumbers) => update.mutate({ workspaceHideNumbers })}
          />
        </Field>
        <RetentionField
          label="Delete transcripts"
          help="Of every meeting in the workspace. When a member chose a shorter time for theirs, that one applies. Slides kept with them go too, also those in the notes. The rest of the notes and the page stay, and so does what was copied or exported."
          days={chosen.transcriptDays}
          everyone
          onChange={(workspaceTranscriptDays) => update.mutate({ workspaceTranscriptDays })}
        />
        <WorkspaceNoticeSettings orgId={workspace.id} workspace={chosen} />
      </div>
    </>
  );
}
