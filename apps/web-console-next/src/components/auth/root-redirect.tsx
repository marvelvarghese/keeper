"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useSession, readStoredToken } from "@/lib/session";
import { readLastWorkspaceSlug } from "@/lib/local-state";
import { resolveLanding } from "@/lib/resolve-landing";
import { workspaceHomePath } from "@/lib/routes";

/**
 * `/`. Signed out stays on the landing page beside it. Signed in goes to the workspace this
 * browser last had open, at once and without a request (the frame checks the
 * workspace still exists); a browser that remembers none asks the API, which
 * is also where a first sign-in and an account with no workspace are told
 * apart (src/lib/landing.ts).
 */
export function RootRedirect() {
  const router = useRouter();
  const { client } = useSession();

  // A client-side navigation to `/` (a stale workspace link, the error and
  // not-found pages) does not run the landing's inline script: hide the
  // landing here, before paint, for anybody with a session.
  React.useLayoutEffect(() => {
    if (readStoredToken()) document.documentElement.setAttribute("data-mz-session", "");
  }, []);

  React.useEffect(() => {
    if (!readStoredToken()) {
      // The landing's boot script hid the page for a token that is gone.
      document.documentElement.removeAttribute("data-mz-session");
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

  // Nothing of its own to show: the landing page renders beside it.
  return null;
}
