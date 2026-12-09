"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { createClient } from "@/lib/api";
import { oauthErrorMessage } from "@/lib/auth-errors";
import { takeReturnTo } from "@/lib/local-state";
import { resolveLanding } from "@/lib/resolve-landing";
import { LOGIN_PATH } from "@/lib/routes";
import { CenteredScreen } from "./centered";

/**
 * Where a provider sign-in returns. The identity worker puts the session token
 * (or an error code) in the URL fragment, which never reaches a server; this
 * reads it, clears it from the address bar, and goes on into the app.
 */
export function OAuthCallback() {
  const router = useRouter();
  const { setToken, target } = useSession();
  const [error, setError] = React.useState<string | null>(null);
  const handled = React.useRef(false);

  React.useEffect(() => {
    if (handled.current) return;
    handled.current = true;

    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const token = params.get("token");
    // Scrub the fragment from the address bar / history so the token does not
    // linger in the URL.
    window.history.replaceState(null, "", window.location.pathname);

    const next = takeReturnTo();
    if (!token) {
      setError(params.get("error") ?? "oauth_failed");
      return;
    }
    setToken(token);
    void resolveLanding(createClient(target, token), next).then((path) => router.replace(path));
  }, [router, setToken, target]);

  if (!error) return <main className="min-h-dvh" aria-busy />;

  return (
    <CenteredScreen heading="Couldn't log in">
      <p className="text-sm text-muted-foreground">{oauthErrorMessage(error)}</p>
      <Button asChild className="mt-4 w-full">
        <Link href={LOGIN_PATH}>Back to log in</Link>
      </Button>
    </CenteredScreen>
  );
}
