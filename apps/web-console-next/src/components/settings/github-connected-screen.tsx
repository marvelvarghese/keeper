"use client";

import * as React from "react";
import { CenteredScreen, CenteredSkeleton } from "@/components/auth/centered";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-require-auth";

type Outcome = { kind: "working" } | { kind: "done"; account: string | null } | { kind: "failed"; message: string };

interface Fragment {
  org: string;
  installationId: number;
  state: string;
  code: string | null;
  error: string | null;
}

function readFragment(hash: string): Fragment | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const org = params.get("org");
  const state = params.get("state");
  const installationId = Number(params.get("installation_id"));
  if (!org || !state || !Number.isSafeInteger(installationId) || installationId <= 0) return null;
  return { org, installationId, state, code: params.get("code"), error: params.get("error") };
}

/**
 * Where GitHub sends the App install back to (KU-9). The installation id,
 * GitHub's user-authorization code and the state are in the URL fragment;
 * this page, signed in as the member who started the connect, completes it.
 * The server binds the installation only for that member and only if the
 * GitHub account that authorized can access it, so an install link someone
 * else started connects nothing here.
 */
export function GithubConnectedScreen() {
  const { client } = useSession();
  const signedIn = useRequireAuth();
  const [outcome, setOutcome] = React.useState<Outcome>({ kind: "working" });
  const ran = React.useRef(false);

  React.useEffect(() => {
    if (!signedIn || ran.current) return;
    ran.current = true;
    const fragment = readFragment(window.location.hash);
    // The code is not left in the address bar or the history.
    window.history.replaceState(null, "", window.location.pathname);
    const fail = (message: string) => setOutcome({ kind: "failed", message });
    if (!fragment) return fail("This link is incomplete. Start connecting GitHub again.");
    if (fragment.error || !fragment.code) return fail("GitHub did not confirm who installed the app.");
    void (async () => {
      try {
        const { connection } = await client.integrations.completeGithub(fragment.org, {
          state: fragment.state,
          installationId: fragment.installationId,
          code: fragment.code!,
        });
        setOutcome({ kind: "done", account: connection.externalAccountLogin ?? null });
        if (window.name === "keeper-github") setTimeout(() => window.close(), 1500);
      } catch (err) {
        fail(err instanceof Error && err.message ? err.message : "Keeper could not connect GitHub.");
      }
    })();
  }, [client, signedIn]);

  if (!signedIn || outcome.kind === "working") return <CenteredSkeleton />;

  if (outcome.kind === "done") {
    return (
      <CenteredScreen heading="GitHub connected">
        <p className="text-sm text-muted-foreground">
          {outcome.account ? `${outcome.account} is connected. ` : ""}You can close this window.
        </p>
      </CenteredScreen>
    );
  }
  return (
    <CenteredScreen heading="GitHub not connected">
      <p className="text-sm text-muted-foreground">{outcome.message}</p>
      <Button className="mt-4" variant="secondary" onClick={() => window.close()}>
        Close
      </Button>
    </CenteredScreen>
  );
}
