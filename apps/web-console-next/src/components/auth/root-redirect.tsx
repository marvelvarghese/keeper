"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useSession, readStoredToken } from "@/lib/session";
import { readLastWorkspaceSlug } from "@/lib/local-state";
import { resolveLanding } from "@/lib/resolve-landing";
import { LOGIN_PATH, workspaceHomePath } from "@/lib/routes";

/**
 * `/`. Signed out goes to sign in. Signed in goes to the workspace this
 * browser last had open, at once and without a request (the frame checks the
 * workspace still exists); a browser that remembers none asks the API, which
 * is also where a first sign-in and an account with no workspace are told
 * apart (src/lib/landing.ts).
 */
export function RootRedirect() {
  const router = useRouter();
  const { client } = useSession();

  React.useEffect(() => {
    if (!readStoredToken()) {
      router.replace(LOGIN_PATH);
      return;
    }
    const remembered = readLastWorkspaceSlug();
    if (remembered) {
      router.replace(workspaceHomePath(remembered));
      return;
    }
    let cancelled = false;
    void resolveLanding(client).then((path) => {
      if (!cancelled) router.replace(path);
    });
    return () => {
      cancelled = true;
    };
  }, [router, client]);

  // Nothing to show: the next thing on screen is the app, or sign in.
  return <main className="min-h-dvh" aria-busy />;
}
