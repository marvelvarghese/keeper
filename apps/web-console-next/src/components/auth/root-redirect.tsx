"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useSession, readStoredToken } from "@/lib/session";
import { readLastWorkspaceSlug } from "@/lib/local-state";
import { resolveLanding } from "@/lib/resolve-landing";
import { LOGIN_PATH, workspaceHomePath } from "@/lib/routes";
import { parseLaunchAction, withLaunchAction } from "@/lib/launch-action";
import { isDesktopApp } from "@/lib/desktop";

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
  // The desktop and phone apps (KN-6, KG-13) never show the landing page:
  // hidden for everybody there.
  React.useLayoutEffect(() => {
    if (readStoredToken() || isDesktopApp()) document.documentElement.setAttribute("data-mz-session", "");
  }, []);

  React.useEffect(() => {
    if (!readStoredToken() && isDesktopApp()) {
      // Signed out in the desktop or phone app: sign in, not the landing page.
      router.replace(LOGIN_PATH);
      return;
    }
    if (!readStoredToken()) {
      // The landing's boot script hid the page for a token that is gone.
      document.documentElement.removeAttribute("data-mz-session");
      return;
    }
    // KN-5: the installed app's shortcuts (`/?action=new-page`, `/?action=search`)
    // are done in the workspace this opens.
    const action = parseLaunchAction(window.location.search);
    const remembered = readLastWorkspaceSlug();
    if (remembered) {
      router.replace(withLaunchAction(workspaceHomePath(remembered), action));
      return;
    }
    let cancelled = false;
    void resolveLanding(client).then((path) => {
      if (!cancelled) router.replace(withLaunchAction(path, action));
    });
    return () => {
      cancelled = true;
    };
  }, [router, client]);

  // Nothing of its own to show: the landing page renders beside it.
  return null;
}
