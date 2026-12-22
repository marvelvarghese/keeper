"use client";

import * as React from "react";
import { TEAMSPACE_NAME_MAX, type TeamspaceAccessMode } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accessHint } from "@/lib/teamspaces";
import { AccessSelect } from "./access-select";
import { useTeamspaceActions } from "./use-teamspaces";

/** KT-3: a name and who can read it. Whoever makes it owns it; the rest is in its settings. */
export function NewTeamspaceForm({ onDone }: { onDone: () => void }) {
  const { workspace } = useFrame();
  const actions = useTeamspaceActions(workspace.id);
  const [name, setName] = React.useState("");
  const [access, setAccess] = React.useState<TeamspaceAccessMode>("open");
  const [busy, setBusy] = React.useState(false);
  const hint = React.useId();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || name.trim() === "") return;
    setBusy(true);
    const made = await actions.create({ name: name.trim(), access });
    setBusy(false);
    if (made) onDone();
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 border-t pt-4">
      <div className="flex flex-wrap gap-2">
        <Input
          autoFocus
          aria-label="Name of the new teamspace"
          placeholder="Name"
          value={name}
          maxLength={TEAMSPACE_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          className="min-w-[160px] flex-1"
        />
        <AccessSelect value={access} onChange={setAccess} describedBy={hint} className="h-9 touch:h-11" />
      </div>
      <p id={hint} className="text-xs text-muted-foreground">
        {accessHint(access)}
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="quiet" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={busy} disabled={name.trim() === ""}>
          Create
        </Button>
      </div>
    </form>
  );
}
