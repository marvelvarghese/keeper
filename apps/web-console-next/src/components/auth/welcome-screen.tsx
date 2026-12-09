"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { appName } from "@/lib/app-config";
import { landingWorkspace } from "@/lib/landing";
import { readLastWorkspaceSlug, writeWelcomed } from "@/lib/local-state";
import { CREATE_WORKSPACE_PATH, workspaceHomePath } from "@/lib/routes";
import { useDropExpiredSession, useProfile, useWorkspaces } from "@/lib/use-account";
import { useRequireAuth } from "@/lib/use-require-auth";
import { CenteredScreen, CenteredSkeleton } from "./centered";

/**
 * First run, shown once after a person's first sign-in (src/lib/landing.ts
 * says when). Sign-in has already made them a workspace, so this is a
 * greeting and a way in.
 *
 * The design has one field here, to name the workspace. Membership has no
 * route that renames an organization, so there is nothing for a field to
 * save; when there is one, the field belongs above Continue.
 */
export function WelcomeScreen() {
  const router = useRouter();
  const signedIn = useRequireAuth();
  const workspaces = useWorkspaces(signedIn);
  const profile = useProfile(signedIn);
  useDropExpiredSession(workspaces.error, profile.error);

  const list = workspaces.data;
  React.useEffect(() => {
    if (list && list.length === 0) router.replace(CREATE_WORKSPACE_PATH);
  }, [list, router]);

  if (!list || list.length === 0) {
    if (workspaces.error && workspaces.error.code !== "unauthenticated") {
      return (
        <CenteredScreen heading={`Welcome to ${appName()}`}>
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
    const workspace = landingWorkspace(list, profile.data?.lastOrgSlug ?? null, readLastWorkspaceSlug())!;
    router.replace(workspaceHomePath(workspace.slug));
  };

  return (
    <CenteredScreen heading={`Welcome to ${appName()}`}>
      <Button className="w-full" autoFocus onClick={enter}>
        Continue
      </Button>
    </CenteredScreen>
  );
}
