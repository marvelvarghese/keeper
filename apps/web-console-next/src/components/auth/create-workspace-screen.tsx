"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { wrap } from "@/lib/api";
import { landingWorkspace } from "@/lib/landing";
import { readLastWorkspaceSlug, writeLastWorkspaceSlug } from "@/lib/local-state";
import { qk } from "@/lib/query";
import { workspaceHomePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useDropExpiredSession, useSignOut, useWorkspaces } from "@/lib/use-account";
import { useRequireAuth } from "@/lib/use-require-auth";
import { suffixedWorkspaceSlug, workspaceNameValue, WORKSPACE_NAME_MAX } from "@/lib/workspace";
import type { PublicOrganization } from "@saas/contracts/membership";
import { CenteredScreen, CenteredSkeleton, FieldError } from "./centered";
import { ConnectCalendarStep } from "./connect-calendar-step";

/**
 * Create a workspace: a name, and Continue; then connecting a calendar
 * (KG-30), which can be skipped. It is where an account with no
 * workspace lands (sign-in normally makes one, best-effort), and what "Create
 * workspace" in the switcher opens; somebody who already has one can cancel
 * back to it.
 */
export function CreateWorkspaceScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { client } = useSession();
  const signedIn = useRequireAuth();
  const workspaces = useWorkspaces(signedIn);
  useDropExpiredSession(workspaces.error);
  const signOut = useSignOut();

  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // KG-30: the workspace just made; the next step offers to connect a calendar.
  const [created, setCreated] = React.useState<PublicOrganization | null>(null);

  if (created) return <ConnectCalendarStep orgId={created.id} slug={created.slug} />;

  const list = workspaces.data;
  if (!list) {
    if (workspaces.error && workspaces.error.code !== "unauthenticated") {
      return (
        <CenteredScreen heading="Create a workspace">
          <p className="text-sm text-muted-foreground">Couldn&apos;t connect.</p>
          <Button variant="secondary" className="mt-3 w-full" onClick={workspaces.reload}>
            Try again
          </Button>
        </CenteredScreen>
      );
    }
    return <CenteredSkeleton />;
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = workspaceNameValue(name);
    if (!value) {
      setError("Give the workspace a name.");
      return;
    }
    setBusy(true);
    setError(null);
    // The API derives the slug from the name. Two workspaces may share a name
    // but not a slug, so when that one is taken, ask once more with a suffix.
    let r = await wrap(() => client.organizations.create({ name: value }));
    if (!r.ok && r.error.code === "conflict") {
      const suffix = Math.random().toString(36).slice(2, 8);
      r = await wrap(() =>
        client.organizations.create({ name: value, slug: suffixedWorkspaceSlug(value, suffix) }),
      );
    }
    if (!r.ok) {
      setBusy(false);
      setError(
        // A plan's workspace limit: the API's sentence is the reason.
        r.error.code === "precondition_failed" && r.error.message
          ? r.error.message
          : "Couldn't create the workspace. Try again.",
      );
      return;
    }
    const created = r.data.organization;
    qc.setQueryData<PublicOrganization[]>(qk.workspaces(), (cur) => [...(cur ?? []), created]);
    writeLastWorkspaceSlug(created.slug);
    setCreated(created);
  };

  const cancelTo = landingWorkspace(list, null, readLastWorkspaceSlug());

  return (
    <CenteredScreen heading="Create a workspace">
      <form onSubmit={submit} noValidate>
        <Label htmlFor="workspace-name">Name</Label>
        <Input
          id="workspace-name"
          name="workspace-name"
          autoComplete="organization"
          autoFocus
          maxLength={WORKSPACE_NAME_MAX}
          className="mt-1.5"
          placeholder="Acme"
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "workspace-name-error" : undefined}
          onChange={(e) => {
            setName(e.target.value);
            if (error) setError(null);
          }}
        />
        <FieldError id="workspace-name-error">{error}</FieldError>
        <Button type="submit" className="mt-3 w-full" loading={busy}>
          Continue
        </Button>
        {cancelTo ? (
          <Button
            variant="quiet"
            className="mt-2 w-full"
            disabled={busy}
            onClick={() => router.replace(workspaceHomePath(cancelTo.slug))}
          >
            Cancel
          </Button>
        ) : (
          // Nowhere to cancel to: the way out is to sign in as somebody else.
          <Button variant="quiet" className="mt-2 w-full" disabled={busy} onClick={() => void signOut()}>
            Log out
          </Button>
        )}
      </form>
    </CenteredScreen>
  );
}
