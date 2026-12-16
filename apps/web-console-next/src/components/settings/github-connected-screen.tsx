"use client";

import * as React from "react";
import { CenteredScreen, CenteredSkeleton } from "@/components/auth/centered";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-require-auth";

type Outcome =
  | { kind: "working" }
  | { kind: "confirm"; fragment: Fragment & { code: string }; account: string | null; accountType: string | null }
  | { kind: "done"; account: string | null }
  | { kind: "failed"; message: string };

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
 * this page, signed in as the member who started the connect, shows the
 * GitHub account it is about to connect and completes only when the member
 * confirms. The server binds the installation only for that member and only
 * if the GitHub account that authorized owns it, so an install link someone
 * else started connects nothing, and a link someone else built for the
 * member's own connect never connects without the member seeing whose
 * account it is.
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
    const code = fragment.code;
    void (async () => {
      try {
        const preview = await client.integrations.previewGithub(fragment.org, {
          state: fragment.state,
          installationId: fragment.installationId,
        });
        setOutcome({
          kind: "confirm",
          fragment: { ...fragment, code },
          account: preview.accountLogin,
          accountType: preview.accountType,
        });
      } catch (err) {
        fail(err instanceof Error && err.message ? err.message : "Keeper could not connect GitHub.");
      }
    })();
  }, [client, signedIn]);

  const confirm = async (fragment: Fragment & { code: string }) => {
    setOutcome({ kind: "working" });
    try {
      const { connection } = await client.integrations.completeGithub(fragment.org, {
        state: fragment.state,
        installationId: fragment.installationId,
        code: fragment.code,
      });
      setOutcome({ kind: "done", account: connection.externalAccountLogin ?? null });
      if (window.name === "keeper-github") setTimeout(() => window.close(), 1500);
    } catch (err) {
      setOutcome({
        kind: "failed",
        message: err instanceof Error && err.message ? err.message : "Keeper could not connect GitHub.",
      });
    }
  };

  if (!signedIn || outcome.kind === "working") return <CenteredSkeleton />;

  if (outcome.kind === "confirm") {
    const what = outcome.account
      ? `the GitHub ${outcome.accountType === "User" ? "account" : "organization"} ${outcome.account}`
      : "this GitHub installation";
    return (
      <CenteredScreen heading="Connect GitHub?">
        <p className="text-sm text-muted-foreground">
          Keeper will connect {what} to this workspace. Continue only if you started this and expected that account.
        </p>
        <div className="mt-4 flex gap-2">
          <Button onClick={() => void confirm(outcome.fragment)}>Connect</Button>
          <Button variant="secondary" onClick={() => window.close()}>
            Cancel
          </Button>
        </div>
      </CenteredScreen>
    );
  }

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
