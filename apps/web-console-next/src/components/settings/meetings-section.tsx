"use client";

import * as React from "react";
import { useFrame } from "@/components/app/frame-context";
import { useMeetingTemplates } from "@/components/meetings/use-meetings";
import { useMeetingPrefs, useUpdateMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { AUTO_RECORD_OPTIONS } from "@/lib/meeting-prefs";
import { DETECT, languageOptions } from "@/lib/meetings/vocabulary";
import { daysOf, deletesSooner, KEEP, keptFor, RETENTION_OPTIONS } from "@/lib/meetings/retention";
import { CalendarSection } from "./calendar-section";
import { DeviceTranscription } from "./device-transcription";
import { Field } from "./field";
import { RecordingNoticeSettings } from "./recording-notice";
import { VocabularySettings } from "./vocabulary";

const GENERAL = "builtin:general";

/**
 * Meetings and calendars (KG-25): the member's calendar connections, whether
 * meetings record on their own, the template notes follow when a meeting
 * names none, and transcribing on this device. Each member's own.
 */
export function MeetingsSection() {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const prefs = useMeetingPrefs(orgId);
  const templates = useMeetingTemplates(orgId);
  const update = useUpdateMeetingPrefs(orgId);
  const current = prefs.data?.prefs;
  const workspaceRule = prefs.data?.workspace;

  return (
    <div className="space-y-6">
      <CalendarSection />

      {prefs.isLoading ? (
        <div className="space-y-6" aria-busy>
          <Skeleton className="h-9 w-full max-w-[320px]" />
          <Skeleton className="h-9 w-full max-w-[320px]" />
        </div>
      ) : current ? (
        <>
          <Field label="Record automatically">
            <Select
              value={current.autoRecord}
              onValueChange={(value) => update.mutate({ autoRecord: value as "off" | "accepted" })}
            >
              <SelectTrigger className="w-full max-w-[320px]" aria-label="Record automatically">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AUTO_RECORD_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Take notes on a calendar meeting that someone else accepted and recording starts when its page opens. You can
              change it for one meeting on the Meetings page.
            </p>
          </Field>

          <Field label="Meeting language">
            <Select value={current.language ?? DETECT} onValueChange={(value) => update.mutate({ language: value === DETECT ? null : value })}>
              <SelectTrigger className="w-full max-w-[320px]" aria-label="Meeting language">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-[320px]">
                <SelectItem value={DETECT}>Detect language</SelectItem>
                {languageOptions().map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1.5 text-sm text-muted-foreground">
              For the meetings you record. You can choose another for one meeting on its page.
            </p>
          </Field>

          <VocabularySettings orgId={orgId} />

          <Field label="Your day on Home">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={current.dayBrief}
                onChange={(e) => update.mutate({ dayBrief: e.target.checked })}
                className="h-3.5 w-3.5 accent-primary"
              />
              Write my day when Keeper opens
            </label>
            <p className="mt-1.5 text-sm text-muted-foreground">
              A few sentences about your meetings, to-dos and yesterday, rewritten as soon as one of them changes.
            </p>
          </Field>

          <Field label="Notes after a meeting">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={current.autoEnhance}
                onChange={(e) => update.mutate({ autoEnhance: e.target.checked })}
                className="h-3.5 w-3.5 accent-primary"
              />
              Write the notes when a recording ends
            </label>
            <p className="mt-1.5 text-sm text-muted-foreground">
              For the meetings you record. They are added below your own notes, which stay as you wrote them. With this off,
              Enhance writes them when you ask.
            </p>
          </Field>

          {prefs.data ? <RecordingNoticeSettings orgId={orgId} data={prefs.data} /> : null}

          <RetentionField
            label="Delete transcripts"
            help="Of the meetings you record. The notes and the page stay."
            days={current.transcriptDays}
            onChange={(transcriptDays) => update.mutate({ transcriptDays })}
          />
          {workspaceRule?.canEdit ? (
            <RetentionField
              label="Delete transcripts in the workspace"
              help="Of every meeting in it. When a member chose a shorter time for theirs, that one applies."
              days={workspaceRule.transcriptDays}
              everyone
              onChange={(workspaceTranscriptDays) => update.mutate({ workspaceTranscriptDays })}
            />
          ) : workspaceRule && workspaceRule.transcriptDays !== null ? (
            <p className="text-sm text-muted-foreground">
              This workspace deletes every transcript {keptFor(workspaceRule.transcriptDays).toLowerCase()}.
            </p>
          ) : null}

          <Field label="Default notes template">
            <Select
              value={current.defaultTemplateId ?? GENERAL}
              onValueChange={(value) => update.mutate({ defaultTemplateId: value === GENERAL ? null : value })}
            >
              <SelectTrigger className="w-full max-w-[320px]" aria-label="Default notes template">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(templates.data ?? []).map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Enhance follows it when a meeting has no template of its own. Workspace templates are under Workspace.
            </p>
          </Field>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Couldn&apos;t load your meeting settings.</p>
      )}

      <DeviceTranscription />
    </div>
  );
}

/** KV-6: how long transcripts are kept. A shorter time asks first: it deletes what is already older. */
function RetentionField({
  label,
  help,
  days,
  everyone = false,
  onChange,
}: {
  label: string;
  help: string;
  days: number | null;
  everyone?: boolean;
  onChange: (days: number | null) => void;
}) {
  const [asked, setAsked] = React.useState<number | null>(null);
  return (
    <Field label={label}>
      <Select
        value={days === null ? KEEP : String(days)}
        onValueChange={(value) => {
          const next = daysOf(value);
          if (deletesSooner(days, next)) setAsked(next);
          else onChange(next);
        }}
      >
        <SelectTrigger className="w-full max-w-[320px]" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {RETENTION_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="mt-1.5 text-sm text-muted-foreground">{help}</p>
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => (open ? undefined : setAsked(null))}
        title={asked === 1 ? "Delete transcripts after 1 day?" : `Delete transcripts after ${asked ?? ""} days?`}
        description={`${everyone ? "Everyone's transcripts" : "Your transcripts"} that are older are deleted within minutes and can't be brought back. The notes stay.`}
        confirmLabel="Delete older transcripts"
        onConfirm={() => onChange(asked)}
      />
    </Field>
  );
}
