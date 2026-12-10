"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { wrap } from "@/lib/api";
import { landingWorkspace } from "@/lib/landing";
import { readLastWorkspaceSlug, writeWelcomed } from "@/lib/local-state";
import { qk } from "@/lib/query";
import { canRenameWorkspace } from "@/lib/roles";
import { CREATE_WORKSPACE_PATH, workspaceHomePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useDropExpiredSession, useProfile, useWorkspaces } from "@/lib/use-account";
import { useRequireAuth } from "@/lib/use-require-auth";
import { workspaceRename, WORKSPACE_NAME_MAX } from "@/lib/workspace";
import type { PublicOrganization } from "@saas/contracts/membership";
import { CenteredScreen, CenteredSkeleton, FieldError } from "./centered";

/**
 * First run, shown once after a person's first sign-in (src/lib/landing.ts
 * says when). Sign-in has already made them a workspace and named it after
 * them; this is the one moment to give it the name they want. Continue saves
 * the name and goes in; Skip goes in with the name it has.
 */
export function WelcomeScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { client } = useSession();
  const signedIn = useRequireAuth();
  const workspaces = useWorkspaces(signedIn);
  const profile = useProfile(signedIn);
  useDropExpiredSession(workspaces.error, profile.error);

  const list = workspaces.data;
  React.useEffect(() => {
    if (list && list.length === 0) router.replace(CREATE_WORKSPACE_PATH);
  }, [list, router]);

  const workspace = list
    ? landingWorkspace(list, profile.data?.lastOrgSlug ?? null, readLastWorkspaceSlug())
    : null;

  const [name, setName] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  if (!list || !workspace) {
    if (workspaces.error && workspaces.error.code !== "unauthenticated") {
      return (
        <CenteredScreen heading="Name your workspace">
          <p className="text-sm text-muted-foreground">Couldn&apos;t load your workspace.</p>
          <Button variant="secondary" className="mt-3 w-full" onClick={workspaces.reload}>
            Try again
          </Button>
        </CenteredScreen>
      );
    }
    return <CenteredSkeleton />;
  }

  const enter = () => {
    if (profile.data) writeWelcomed(profile.data.id);
    router.replace(workspaceHomePath(workspace.slug));
  };

  // Only somebody who may rename the workspace is offered the field; anybody
  // else who lands here (a link, a stale tab) just goes in.
  const mayRename = canRenameWorkspace(workspace.role);
  const value = name ?? workspace.name;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const rename = mayRename ? workspaceRename(workspace.name, value) : "unchanged";
    if (rename === "invalid") {
      setError("Give the workspace a name.");
      return;
    }
    if (rename === "unchanged") {
      enter();
      return;
    }
    setBusy(true);
    setError(null);
    const r = await wrap(() => client.organizations.update(workspace.id, rename));
    if (!r.ok) {
      setBusy(false);
      setError("Couldn't save the name. Try again, or skip.");
      return;
    }
    const saved = r.data.organization;
    qc.setQueryData<PublicOrganization[]>(qk.workspaces(), (cur) =>
      (cur ?? []).map((w) => (w.id === saved.id ? { ...w, name: saved.name } : w)),
    );
    // Stay busy: the next thing the person sees is the app.
    enter();
  };

  return (
    <CenteredScreen heading="Name your workspace">
      <form onSubmit={submit} noValidate>
        {mayRename ? (
          <>
            <Input
              id="workspace-name"
              name="workspace-name"
              aria-label="Workspace name"
              autoComplete="organization"
              autoFocus
              maxLength={WORKSPACE_NAME_MAX}
              value={value}
              disabled={busy}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "workspace-name-error" : undefined}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
            />
            <FieldError id="workspace-name-error">{error}</FieldError>
          </>
        ) : null}
        <Button type="submit" className={mayRename ? "mt-3 w-full" : "w-full"} loading={busy} autoFocus={!mayRename}>
          Continue
        </Button>
        {mayRename ? (
          <Button variant="quiet" className="mt-2 w-full" disabled={busy} onClick={enter}>
            Skip
          </Button>
        ) : null}
      </form>
    </CenteredScreen>
  );
}
