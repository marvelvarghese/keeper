"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useSharedWithMe } from "@/components/pages/use-sharing";
import { wrap } from "@/lib/api";
import { parseSharedPath, sharedLinkTarget } from "@/lib/guest";
import { loginPathFor } from "@/lib/redirect";
import { useSession } from "@/lib/session";
import { useDropExpiredSession, useProfile, useWorkspaces } from "@/lib/use-account";
import { beginSignOut, useRequireAuth } from "@/lib/use-require-auth";
import { CenteredScreen, CenteredSkeleton } from "./centered";

/**
 * KS-8: `/shared/<org>/<page>`, where a share email's link opens. Signed out,
 * the person signs in and comes back here. Signed in: a member of the
 * workspace goes to the page's ordinary address; a guest to the same
 * address, which the frame shows as the guest frame (src/lib/guest.ts). Anyone
 * else is told the page was not shared with the address they signed in with.
 */
export function SharedLinkScreen() {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const { client, setToken } = useSession();
  const link = parseSharedPath(pathname);

  const signedIn = useRequireAuth();
  const profile = useProfile(signedIn);
  const workspaces = useWorkspaces(signedIn);
  const shared = useSharedWithMe(signedIn && link !== null);
  useDropExpiredSession(workspaces.error, profile.error);

  const target =
    link && workspaces.data && (shared.isSuccess || shared.isError)
      ? sharedLinkTarget(link, workspaces.data, shared.data ?? null, { failed: shared.isError })
      : null;

  const to = target && (target.kind === "member" || target.kind === "guest") ? target.path : null;
  React.useEffect(() => {
    if (to) router.replace(to);
  }, [to, router]);

  if (target?.kind === "error") {
    return (
      <CenteredScreen heading="Shared page">
        <p className="text-sm text-muted-foreground">Couldn&apos;t check what was shared with you.</p>
        <Button variant="secondary" className="mt-2 w-full" onClick={() => void shared.refetch()}>
          Try again
        </Button>
      </CenteredScreen>
    );
  }
  if (link && (!target || target.kind !== "none")) return <CenteredSkeleton />;

  return (
    <CenteredScreen heading="Shared page">
      <p className="text-sm text-muted-foreground">
        {link
          ? `This page isn't shared with ${profile.data?.email ?? "this account"}.`
          : "This link isn't complete."}
      </p>
      {link ? (
        <Button
          variant="quiet"
          className="mt-2 w-full"
          onClick={async () => {
            // Sign out and come straight back here to sign in as the shared address.
            await wrap(() => client.auth.logout());
            beginSignOut();
            setToken(null);
            window.location.assign(loginPathFor(pathname));
          }}
        >
          Log in with another email
        </Button>
      ) : null}
    </CenteredScreen>
  );
}
