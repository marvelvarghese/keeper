"use client";

import * as React from "react";
import { isMailProvider } from "@saas/contracts/mail";
import { CenteredScreen, CenteredSkeleton } from "@/components/auth/centered";
import { Button } from "@/components/ui/button";
import { readConnectedFragment, takeConnect } from "@/lib/calendar";
import { mailConnectKey, mailRefusal } from "@/lib/mail";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-require-auth";

type Outcome = { kind: "working" } | { kind: "done"; address: string | null } | { kind: "failed"; message: string };

/** The connect window's last page (KX-3), as calendar-connected-screen.tsx is the calendar's: only who started it, in this browser, completes it. */
export function MailConnectedScreen() {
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
    if (!fragment || !isMailProvider(fragment.provider)) return fail("This link is incomplete. Start again from the follow-up.");
    const { provider, code, state } = fragment as { provider: "google" | "microsoft"; code: string | null; state: string };
    if (fragment.error || !code) return fail(mailRefusal(provider));
    if (!pending || pending.provider !== mailConnectKey(provider)) return fail("Start connecting from a follow-up in this browser, then try again.");
    void (async () => {
      try {
        const { account } = await client.integrations.mail.complete(pending.orgId, provider, { code, state, codeVerifier: pending.verifier });
        setOutcome({ kind: "done", address: account.address });
        // The window the app opened closes itself; one opened by hand stays.
        if (window.name === "keeper-mail") setTimeout(() => window.close(), 1500);
      } catch (err) {
        fail(err instanceof Error && err.message ? err.message : "Keeper could not connect your mail.");
      }
    })();
  }, [client, signedIn]);

  if (!signedIn || outcome.kind === "working") return <CenteredSkeleton />;
  return outcome.kind === "done" ? (
    <CenteredScreen heading="Mail connected">
      <p className="text-sm text-muted-foreground">{outcome.address ? `You can send from ${outcome.address}. ` : ""}Nothing was sent. Go back to your follow-up.</p>
    </CenteredScreen>
  ) : (
    <CenteredScreen heading="Mail not connected">
      <p className="text-sm text-muted-foreground">{outcome.message}</p>
      <Button className="mt-4" variant="secondary" onClick={() => window.close()}>
        Close
      </Button>
    </CenteredScreen>
  );
}
