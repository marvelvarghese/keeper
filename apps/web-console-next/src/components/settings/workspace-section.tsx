"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useFrame } from "@/components/app/frame-context";
import { wrap } from "@/lib/api";
import { qk } from "@/lib/query";
import { canRenameWorkspace } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { workspaceAddress, workspaceRename, WORKSPACE_NAME_MAX } from "@/lib/workspace";
import type { PublicOrganization } from "@saas/contracts/membership";
import { Field } from "./field";
import { MeetingTemplatesSection } from "./meeting-templates-section";

/**
 * Workspace: its name and its address. An owner or admin edits the name in
 * place: it saves when the field is left or Enter is pressed. The address
 * does not change with the name, so links people have shared keep working.
 * Below them, the workspace's meeting templates (KG-8).
 */
export function WorkspaceSection() {
  const { workspace } = useFrame();
  // The dialog only renders in the browser, so the host is known.
  const host = typeof window === "undefined" ? "" : window.location.host;
  return (
    <div className="space-y-6">
      <Field label="Name" {...(canRenameWorkspace(workspace.role) ? { htmlFor: "workspace-name" } : {})}>
        {canRenameWorkspace(workspace.role) ? (
          <NameField workspace={workspace} />
        ) : (
          <div className="break-words">{workspace.name}</div>
        )}
      </Field>
      <Field label="URL">
        <div className="break-all">{workspaceAddress(host, workspace.slug)}</div>
      </Field>
      <div className="border-t pt-6">
        <MeetingTemplatesSection />
      </div>
    </div>
  );
}

function NameField({ workspace }: { workspace: PublicOrganization }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [name, setName] = React.useState(workspace.name);
  const [error, setError] = React.useState<string | null>(null);
  const saving = React.useRef(false);

  // Follow the saved name (a save, a rename from another tab), keyed on it so
  // typing is never overwritten by a background refetch.
  React.useEffect(() => {
    setName(workspace.name);
  }, [workspace.name]);

  const save = async () => {
    if (saving.current) return;
    const rename = workspaceRename(workspace.name, name);
    if (rename === "unchanged") {
      setName(workspace.name);
      return;
    }
    if (rename === "invalid") {
      setError("Give the workspace a name.");
      return;
    }
    saving.current = true;
    const r = await wrap(() => client.organizations.update(workspace.id, rename));
    saving.current = false;
    if (!r.ok) {
      setError("Couldn't save the name. Try again.");
      return;
    }
    // Write it into the shared list: the sidebar and the switcher follow at
    // once, without a refetch or a reload.
    const saved = r.data.organization;
    qc.setQueryData<PublicOrganization[]>(qk.workspaces(), (list) =>
      (list ?? []).map((w) => (w.id === saved.id ? { ...w, name: saved.name } : w)),
    );
    toast("Saved");
  };

  return (
    <>
      <Input
        id="workspace-name"
        className="max-w-[400px]"
        value={name}
        maxLength={WORKSPACE_NAME_MAX}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "workspace-name-error" : undefined}
        onChange={(e) => {
          setName(e.target.value);
          if (error) setError(null);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape" && name !== workspace.name) {
            // Put the saved name back; a second Escape closes Settings.
            e.stopPropagation();
            setName(workspace.name);
            setError(null);
          }
        }}
      />
      {error ? (
        <p id="workspace-name-error" role="alert" className="mt-2 text-sm text-destructive-strong">
          {error}
        </p>
      ) : null}
    </>
  );
}
