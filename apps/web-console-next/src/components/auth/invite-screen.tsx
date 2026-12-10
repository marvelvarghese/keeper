"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { wrap } from "@/lib/api";
import { inviteView, joinFailure, type JoinFailure } from "@/lib/invite";
import { writeLastWorkspaceSlug, writeWelcomed } from "@/lib/local-state";
import { useApiQuery, qk } from "@/lib/query";
import { loginPathFor } from "@/lib/redirect";
import { invitePath, isInviteToken, workspaceHomePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useDropExpiredSession, useProfile, useWorkspaces } from "@/lib/use-account";
import { beginSignOut, useRequireAuth } from "@/lib/use-require-auth";
import type { PublicOrganization } from "@saas/contracts/membership";
import { CenteredScreen, CenteredSkeleton } from "./centered";

/**
 * `/invite/<token>`: where an invitation's link opens. Signed out, the person
 * is sent to sign in and comes back here. Signed in, they see which workspace
 * it is for and one button; joining lands them on that workspace's Home.
 *
 * The token is read from the address and sent only in request bodies.
 */
export function InviteScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { client, setToken } = useSession();
  const token = useParams<{ token: string }>()?.token ?? "";
  const tokenValid = isInviteToken(token);

  const signedIn = useRequireAuth();
  const profile = useProfile(signedIn);
  const workspaces = useWorkspaces(signedIn);
  const preview = useApiQuery(
    qk.invitationPreview(token),
    () => wrap(async () => (await client.memberships.previewInvitation({ token })).invitation),
    { enabled: signedIn && tokenValid },
  );
  useDropExpiredSession(profile.error, preview.error);

  const [joining, setJoining] = React.useState(false);
  const [failure, setFailure] = React.useState<JoinFailure | null>(null);

  /** The Home of a workspace the person belongs to, or the root, which finds one. */
  const homeOf = (organizationId: string | null): string => {
    const found = organizationId ? workspaces.data?.find((w) => w.id === organizationId) : undefined;
    return found ? workspaceHomePath(found.slug) : "/";
  };

  const view = inviteView({
    tokenValid,
    loading: !signedIn || preview.loading || (!preview.data && !preview.error),
    preview: preview.data,
    error: preview.error,
  });

  if (view.kind === "loading") return <CenteredSkeleton />;

  if (view.kind === "retry") {
    return (
      <CenteredScreen heading="Invitation">
        <p className="text-sm text-muted-foreground">{view.line}</p>
        <Button variant="secondary" className="mt-3 w-full" onClick={preview.reload}>
          Try again
        </Button>
      </CenteredScreen>
    );
  }

  if (view.kind === "closed") {
    const wrongEmail = preview.data?.status === "pending" && !preview.data.emailMatches;
    return (
      <Closed heading={view.heading} line={view.line} home={homeOf(view.organizationId)}>
        {wrongEmail ? (
          <Button
            variant="quiet"
            className="mt-2 w-full"
            onClick={async () => {
              // Sign out and come straight back here to sign in as the invited address.
              await wrap(() => client.auth.logout());
              beginSignOut();
              setToken(null);
              window.location.assign(loginPathFor(invitePath(token)));
            }}
          >
            Log in with another email
          </Button>
        ) : null}
      </Closed>
    );
  }

  const { organizationId, organizationName } = view;
  const heading = `Join ${organizationName}`;

  if (failure?.kind === "closed") {
    return <Closed heading={heading} line={failure.line} home={homeOf(failure.alreadyMember ? organizationId : null)} />;
  }

  const join = async () => {
    setJoining(true);
    setFailure(null);
    const r = await wrap(() => client.memberships.acceptInvitation(organizationId, { token }));
    if (!r.ok) {
      const failed = joinFailure(r.error);
      // Already a member: make sure the list this screen links from has it.
      if (failed.kind === "closed" && failed.alreadyMember) workspaces.reload();
      setJoining(false);
      setFailure(failed);
      return;
    }
    // Read the list again: the workspace just joined is in it now, with its
    // address. Stay busy; the next thing the person sees is its Home.
    const list = await wrap(async () => (await client.organizations.list()).organizations);
    const joined = list.ok ? list.data.find((w) => w.id === organizationId) : undefined;
    if (list.ok) qc.setQueryData<PublicOrganization[]>(qk.workspaces(), list.data);
    // They came for this workspace: the first-run screen is not for them.
    if (profile.data) writeWelcomed(profile.data.id);
    if (joined) writeLastWorkspaceSlug(joined.slug);
    router.replace(joined ? workspaceHomePath(joined.slug) : "/");
  };

  return (
    <CenteredScreen heading={heading}>
      <Button className="w-full" autoFocus loading={joining} onClick={() => void join()}>
        Join workspace
      </Button>
      {failure ? (
        <p role="alert" className="mt-2 text-sm text-destructive-strong">
          {failure.line}
        </p>
      ) : null}
    </CenteredScreen>
  );
}

/** Nothing to join: one line and a way Home. */
function Closed({
  heading,
  line,
  home,
  children,
}: {
  heading: string;
  line: string;
  home: string;
  children?: React.ReactNode;
}) {
  return (
    <CenteredScreen heading={heading}>
      <p className="text-sm text-muted-foreground">{line}</p>
      <Button asChild variant="secondary" className="mt-3 w-full">
        <Link href={home}>Go to Home</Link>
      </Button>
      {children}
    </CenteredScreen>
  );
}
