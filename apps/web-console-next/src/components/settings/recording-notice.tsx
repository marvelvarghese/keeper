"use client";

import * as React from "react";
import { RECORDING_NOTICE_LINK, type GetMeetingPrefsResponse } from "@saas/contracts/meetings";
import { useUpdateMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { Button } from "@/components/ui/button";
import { appName } from "@/lib/app-config";
import { noticeProblem, noticeText } from "@/lib/meetings/notice";
import { Field } from "./field";

const LINK_HELP = `A link to see or stop the recording is added at the end, or where you write ${RECORDING_NOTICE_LINK}.`;

/** KW-1: the notice to paste when recording others: a member's, and the workspace's before it. */
export function RecordingNoticeSettings({ orgId, data }: { orgId: string; data: GetMeetingPrefsResponse }) {
  const update = useUpdateMeetingPrefs(orgId);
  const { prefs, workspace } = data;
  const required = workspace?.noticeRequired ?? false;
  const ours = noticeText({ workspace: null, own: null, languages: [prefs.language, navigator.language], app: appName(), link: null });

  return (
    <Field label="Recording notice">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={required || prefs.noticeOffer !== false}
          disabled={required}
          onChange={(e) => update.mutate({ noticeOffer: e.target.checked })}
          className="h-3.5 w-3.5 accent-primary"
        />
        Offer a notice to paste when I record others
      </label>
      {required ? <p className="mt-1.5 text-sm text-muted-foreground">Your workspace has it offered at every recording.</p> : null}
      {workspace?.noticeText ? (
        <p className="mt-1.5 text-sm text-muted-foreground">
          Your workspace wrote the text: <span className="whitespace-pre-wrap">{workspace.noticeText}</span>
        </p>
      ) : (
        <NoticeTextField label="Your notice" help={LINK_HELP} saved={prefs.noticeText} ours={ours} onSave={(text) => update.mutateAsync({ noticeText: text })} />
      )}
    </Field>
  );
}

/** The workspace's, for its owners and admins (Settings → Recording and AI). */
export function WorkspaceNoticeSettings({ orgId, workspace }: { orgId: string; workspace: NonNullable<GetMeetingPrefsResponse["workspace"]> }) {
  const update = useUpdateMeetingPrefs(orgId);
  return (
    <Field label="Recording notice in the workspace">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={workspace.noticeRequired ?? false}
          onChange={(e) => update.mutate({ workspaceNoticeRequired: e.target.checked })}
          className="h-3.5 w-3.5 accent-primary"
        />
        Offer it at every recording, to everyone
      </label>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Members can&apos;t turn it off then. Whether they paste it is up to them.
      </p>
      <NoticeTextField
        label="The workspace's notice"
        help={LINK_HELP}
        saved={workspace.noticeText ?? null}
        ours="Leave empty to use each member's own"
        onSave={(text) => update.mutateAsync({ workspaceNoticeText: text })}
      />
    </Field>
  );
}

function NoticeTextField({
  label,
  help,
  saved,
  ours,
  onSave,
}: {
  label: string;
  help: string;
  saved: string | null;
  /** What is used while the box is empty. */
  ours: string;
  onSave: (text: string | null) => Promise<unknown>;
}) {
  const id = React.useId();
  // Null while the box shows what is saved.
  const [draft, setDraft] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const text = draft ?? saved ?? "";
  const problem = noticeProblem(text);
  const save = async () => {
    setSaving(true);
    try {
      await onSave(text.trim() || null);
      setDraft(null);
    } catch {
      // The hook said so; the text stays in the box.
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-2">
      <textarea
        id={id}
        rows={3}
        aria-label={label}
        aria-invalid={problem !== null}
        aria-describedby={`${id}-help`}
        value={text}
        placeholder={ours}
        onChange={(e) => setDraft(e.target.value)}
        className="w-full max-w-[420px] rounded-md border bg-background px-2.5 py-2 text-base leading-normal placeholder:text-muted-foreground md:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p id={`${id}-help`} role={problem ? "alert" : undefined} className={problem ? "mt-1 text-sm text-destructive" : "mt-1 text-sm text-muted-foreground"}>
        {problem ?? help}
      </p>
      {draft !== null && draft !== (saved ?? "") ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" disabled={problem !== null} loading={saving} onClick={() => void save()}>
            Save
          </Button>
          <Button size="sm" variant="quiet" disabled={saving} onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}
