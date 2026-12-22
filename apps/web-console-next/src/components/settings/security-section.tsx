"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { UpdateWorkspaceSettingsRequest, WorkspaceSettingsResponse } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { publishedLine } from "@/lib/workspace-settings";

/** KT-5: what the workspace lets its people do, for its owners and admins. */
export function SecuritySection() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = qk.workspaceSettings(workspace.id);
  const settings = useQuery<WorkspaceSettingsResponse>({ queryKey: key, queryFn: () => client.workspaceSettings.get(workspace.id) });
  const [saving, setSaving] = React.useState(false);
  const [asking, setAsking] = React.useState(false);

  // Shown once the server has said yes: a setting that looks on and is not is worse than a wait.
  const save = async (change: UpdateWorkspaceSettingsRequest) => {
    setSaving(true);
    try {
      qc.setQueryData(key, await client.workspaceSettings.update(workspace.id, change));
      // What the share dialog, the page menu and the directory offer.
      void qc.invalidateQueries({ queryKey: qk.pages(workspace.id) });
    } catch {
      toast("Couldn't save the setting");
      void settings.refetch();
    } finally {
      setSaving(false);
    }
  };
  const unpublishAll = async () => {
    try {
      await client.workspaceSettings.unpublishAll(workspace.id);
      toast("Everything is unpublished");
    } catch {
      toast("Couldn't unpublish everything");
    }
    void qc.invalidateQueries({ queryKey: qk.pages(workspace.id) });
    await settings.refetch();
  };

  if (settings.isLoading)
    return (
      <div aria-busy className="space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  if (!settings.data)
    return (
      <div>
        <p className="text-muted-foreground">Couldn&apos;t load the security settings.</p>
        <Button variant="secondary" className="mt-3" onClick={() => void settings.refetch()}>
          Try again
        </Button>
      </div>
    );

  const { settings: s, published } = settings.data;
  const live = publishedLine(published);
  return (
    <div>
      <p className="text-sm text-muted-foreground">These hold for everyone in the workspace, owners and admins too.</p>
      <div className="mt-3">
        <Toggle
          label="Invite guests"
          hint="Share a page with someone outside the workspace. Turning this off keeps the guests you have; remove them in Members."
          checked={s.guestsAllowed}
          disabled={saving}
          onChange={(guestsAllowed) => void save({ guestsAllowed })}
        />
        <Toggle
          label="Publish to the web"
          hint="Make a page or a form open to anyone with its link. Turning this off stops new links; the ones there keep working."
          checked={s.publishAllowed}
          disabled={saving}
          onChange={(publishAllowed) => void save({ publishAllowed })}
        >
          {live ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm">{live}</span>
              <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
                Unpublish all
              </Button>
            </div>
          ) : null}
        </Toggle>
        <Toggle
          label="Export pages"
          hint="Download pages as Markdown or HTML, by people, agents and API keys. People can still copy what they can read."
          checked={s.exportAllowed}
          disabled={saving}
          onChange={(exportAllowed) => void save({ exportAllowed })}
        />
        <div className="flex items-start justify-between gap-6 py-3">
          <div className="min-w-0">
            <p className="text-sm">Who can create teamspaces</p>
            <p className="text-sm text-muted-foreground">Viewers never can.</p>
          </div>
          <Select value={s.teamspaceCreation} disabled={saving} onValueChange={(v) => void save({ teamspaceCreation: v as "members" | "admins" })}>
            <SelectTrigger aria-label="Who can create teamspaces">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="members">Every member</SelectItem>
              <SelectItem value="admins">Owners and admins</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Unpublish everything?"
        description={`${live ?? "Every public link"} Every link stops working within a minute, and publishing again makes a new one.`}
        confirmLabel="Unpublish all"
        onConfirm={unpublishAll}
      />
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  const hintId = React.useId();
  return (
    <div className="border-b py-3">
      <label className="flex items-start justify-between gap-6">
        <span className="min-w-0">
          <span className="block text-sm">{label}</span>
          <span id={hintId} className="block text-sm text-muted-foreground">
            {hint}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-describedby={hintId}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.currentTarget.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-foreground"
        />
      </label>
      {children}
    </div>
  );
}
