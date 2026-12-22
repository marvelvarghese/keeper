"use client";

import * as React from "react";
import { isCalendarProvider } from "@saas/contracts/calendar";
import { CenteredScreen, CenteredSkeleton } from "@/components/auth/centered";
import { Button } from "@/components/ui/button";
import { readConnectedFragment, refusalMessage, takeConnect } from "@/lib/calendar";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-require-auth";

type Outcome = { kind: "working" } | { kind: "done"; email: string | null } | { kind: "failed"; message: string };

/**
 * Where Google or Microsoft sends the connect popup back to (keeper-meetings KG-15). The
 * code and state are in the URL fragment; this page — signed in as the
 * member who started the connect in this browser — completes it with the
 * PKCE verifier kept at the start, then closes itself. A consent link that
 * someone else started completes nothing here: the server answers
 * "not yours", and nothing is stored.
 */
export function CalendarConnectedScreen() {
  const { client } = useSession();
  const signedIn = useRequireAuth();
  const [outcome, setOutcome] = React.useState<Outcome>({ kind: "working" });
  const ran = React.useRef(false);

  React.useEffect(() => {
    if (!signedIn || ran.current) return;
    ran.current = true;
    const fragment = readConnectedFragment(window.location.hash);
    // The code is not left in the address bar or the history.
    window.history.replaceState(null, "", window.location.pathname);
    const pending = takeConnect(new Date());
    const fail = (message: string) => setOutcome({ kind: "failed", message });
    if (!fragment || !isCalendarProvider(fragment.provider)) return fail("This link is incomplete. Start again from Settings.");
    if (fragment.error || !fragment.code) return fail(refusalMessage(fragment.provider));
    if (!pending || pending.provider !== fragment.provider) {
      return fail("Start connecting from Settings in this browser, then try again.");
    }
    const provider = fragment.provider;
    void (async () => {
      try {
        const { account } = await client.integrations.calendar.complete(pending.orgId, provider, {
          code: fragment.code!,
          state: fragment.state,
          codeVerifier: pending.verifier,
        });
        setOutcome({ kind: "done", email: account.accountEmail });
        // The window the app opened closes itself; one opened by hand stays.
        if (window.name === "keeper-calendar") setTimeout(() => window.close(), 1500);
      } catch (err) {
        const message = err instanceof Error && err.message ? err.message : "Keeper could not connect your calendar.";
        fail(message);
      }
    })();
  }, [client, signedIn]);

  if (!signedIn || outcome.kind === "working") return <CenteredSkeleton />;

  if (outcome.kind === "done") {
    return (
      <CenteredScreen heading="Calendar connected">
        <p className="text-sm text-muted-foreground">
          {outcome.email ? `${outcome.email} is connected. ` : ""}Your meetings show on Home. You can close this window.
        </p>
      </CenteredScreen>
    );
  }
  return (
    <CenteredScreen heading="Calendar not connected">
      <p className="text-sm text-muted-foreground">{outcome.message}</p>
      <Button className="mt-4" variant="secondary" onClick={() => window.close()}>
        Close
      </Button>
    </CenteredScreen>
  );
}
