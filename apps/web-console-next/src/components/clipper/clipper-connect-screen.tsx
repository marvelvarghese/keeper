"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { CLIPPER_LABEL } from "@saas/contracts/clipper";
import { CenteredScreen, CenteredSkeleton } from "@/components/auth/centered";
import { Button } from "@/components/ui/button";
import { appName } from "@/lib/app-config";
import { clipperNonce, connectClipper, findClipper } from "@/lib/clipper";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-require-auth";

type Step = "looking" | "missing" | "confirm" | "connecting" | "done" | "failed";

const RELOADED_KEY = "keeper-clipper-reloaded";

/**
 * Connecting the web clipper: the person, signed in here, lets the extension
 * that opened this page have a session of its own. Nothing is offered until
 * the extension has answered, so a link to this page from anywhere else
 * makes nothing.
 */
export function ClipperConnectScreen() {
  const { client } = useSession();
  const signedIn = useRequireAuth();
  const profile = useQuery({ queryKey: qk.profile(), queryFn: async () => (await client.auth.getProfile()).user, enabled: signedIn });
  const [step, setStep] = React.useState<Step>("looking");
  const nonce = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!signedIn) return;
    let here = true;
    nonce.current = clipperNonce(window.location.search);
    if (!nonce.current) {
      setStep("missing");
      return;
    }
    void findClipper(window, nonce.current).then((found) => {
      if (!here) return;
      // Signing in came here without loading the page, and an extension is only on pages that load.
      if (!found && sessionStorage.getItem(RELOADED_KEY) !== nonce.current) {
        sessionStorage.setItem(RELOADED_KEY, nonce.current!);
        window.location.reload();
        return;
      }
      setStep(found ? "confirm" : "missing");
    });
    return () => {
      here = false;
    };
  }, [signedIn]);

  const connect = async () => {
    setStep("connecting");
    try {
      setStep((await connectClipper(window, client.auth, CLIPPER_LABEL, nonce.current!)) ? "done" : "failed");
    } catch {
      setStep("failed");
    }
  };

  if (!signedIn || step === "looking") return <CenteredSkeleton />;

  if (step === "missing") {
    return (
      <CenteredScreen heading="Open this from the clipper">
        <p className="text-sm text-muted-foreground">Click the {appName()} Web Clipper in your browser&apos;s toolbar, then Connect.</p>
      </CenteredScreen>
    );
  }
  if (step === "done") {
    return (
      <CenteredScreen heading="Web Clipper connected">
        <p className="text-sm text-muted-foreground">
          Close this tab and click the clipper on any page to save it. You can disconnect it in Settings, under My account.
        </p>
      </CenteredScreen>
    );
  }
  if (step === "failed") {
    return (
      <CenteredScreen heading="Web Clipper not connected">
        <p className="text-sm text-muted-foreground">Something went wrong. Click the clipper again to start over.</p>
      </CenteredScreen>
    );
  }
  return (
    <CenteredScreen heading={`Connect ${appName()} Web Clipper?`}>
      <p className="text-sm text-muted-foreground">
        It will see your workspaces and the names of your pages, and save new pages{profile.data?.email ? ` as ${profile.data.email}` : ""}. It can&apos;t read or change what is in
        them.
      </p>
      <div className="mt-4 flex gap-2">
        <Button loading={step === "connecting"} onClick={() => void connect()}>
          Connect
        </Button>
        <Button variant="secondary" disabled={step === "connecting"} onClick={() => window.close()}>
          Cancel
        </Button>
      </div>
    </CenteredScreen>
  );
}
