"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { createClient } from "@/lib/api";
import { oauthErrorMessage, offersEmailCode } from "@/lib/auth-errors";
import { SSO_NOTICE_FULL } from "@saas/contracts/sso";
import { takeAttempt, takeReturnTo, writeAtProvider } from "@/lib/local-state";
import { resolveLanding } from "@/lib/resolve-landing";
import { LOGIN_PATH, LOGIN_WITH_CODE_PATH } from "@/lib/routes";
import { isThisAttempt } from "@/lib/sign-in-attempt";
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
  const [next, setNext] = React.useState<string | null>(null);
  // Signed in, and there is something to say before the app opens.
  const [landing, setLanding] = React.useState<string | null>(null);
  const handled = React.useRef(false);

  React.useEffect(() => {
    if (handled.current) return;
    handled.current = true;

    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const token = params.get("token");
    const ours = isThisAttempt(window.location.search, takeAttempt());
    // Scrub the fragment from the address bar / history so the token does not
    // linger in the URL.
    window.history.replaceState(null, "", window.location.pathname);

    writeAtProvider(false);
    const next = takeReturnTo();
    if (!token || !ours) {
      setNext(next);
      setError(token ? "not_started_here" : (params.get("error") ?? "oauth_failed"));
      return;
    }
    setToken(token);
    void resolveLanding(createClient(target, token), next).then((path) => (params.get("notice") === SSO_NOTICE_FULL ? setLanding(path) : router.replace(path)));
  }, [router, setToken, target]);

  if (landing)
    return (
      <CenteredScreen heading="You're logged in">
        <p className="text-sm text-muted-foreground">Your company&apos;s workspace has no place left on its plan, so you weren&apos;t added to it. Ask an admin of the workspace to make room, then log in again.</p>
        <Button className="mt-4 w-full" onClick={() => router.replace(landing)}>
          Continue
        </Button>
      </CenteredScreen>
    );
  if (!error) return <main className="min-h-dvh" aria-busy />;

  return (
    <CenteredScreen heading="Couldn't log in">
      <p className="text-sm text-muted-foreground">{oauthErrorMessage(error)}</p>
      <Button asChild className="mt-4 w-full">
        <Link href={next ? `${LOGIN_PATH}?next=${encodeURIComponent(next)}` : LOGIN_PATH}>Back to log in</Link>
      </Button>
      {offersEmailCode(error) ? (
        <Button asChild variant="quiet" className="mt-2 w-full">
          <Link href={next ? `${LOGIN_WITH_CODE_PATH}&next=${encodeURIComponent(next)}` : LOGIN_WITH_CODE_PATH}>Use an email code instead</Link>
        </Button>
      ) : null}
    </CenteredScreen>
  );
}
