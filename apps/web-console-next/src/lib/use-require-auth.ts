"use client";

import * as React from "react";
import { useSession, readStoredToken } from "@/lib/session";
import { loginPathFor } from "@/lib/redirect";

// Set by an explicit log out, which goes to plain /login: there is no "where
// they were going" to return to. The page is replaced right after, so this
// never needs resetting.
let signingOut = false;
export function beginSignOut(): void {
  signingOut = true;
}

/**
 * True once the browser has a session. With none, sends the visitor to sign in
 * and remembers where they were going (`/login?next=…`).
 *
 * The token is hydrated synchronously from localStorage in the provider, so on
 * a reload or deep link it is already set on the first render. Storage is
 * re-checked directly before redirecting, so somebody who has a token is never
 * bounced because context state has not propagated yet.
 */
export function useRequireAuth(): boolean {
  const { token } = useSession();
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    setReady(true);
    if (signingOut) return;
    if (!token && !readStoredToken()) {
      const here = `${window.location.pathname}${window.location.search}`;
      window.location.replace(loginPathFor(here));
    }
  }, [token]);
  return ready && !!token;
}
