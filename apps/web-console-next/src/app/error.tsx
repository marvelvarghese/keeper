"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CenteredScreen } from "@/components/auth/centered";
import { isChunkLoadError, recoverInBrowser } from "@/lib/chunk-recovery";

/**
 * The error boundary for every screen. Rendered inside the root layout, so the
 * app's styles are available. Keeps one screen's fault from blanking the app.
 *
 * A chunk the old build named and a deploy removed (KP-22) is not a fault:
 * the tab reloads once into the new build (src/lib/chunk-recovery.ts), and
 * says so instead of "Something went wrong" while it does.
 */
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [reloading, setReloading] = React.useState(() => isChunkLoadError(error));

  React.useEffect(() => {
    console.error("Error boundary:", error);
    let live = true;
    void recoverInBrowser(error).then((decision) => {
      if (live) setReloading(decision === "reload");
    });
    return () => {
      live = false;
    };
  }, [error]);

  if (reloading) return <CenteredScreen heading="Loading the new version…" />;

  return (
    <CenteredScreen heading="Something went wrong">
      <Button className="w-full" onClick={() => reset()}>
        Try again
      </Button>
      <Button asChild variant="quiet" className="mt-2 w-full">
        <Link href="/">Back to Home</Link>
      </Button>
    </CenteredScreen>
  );
}
