"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CenteredScreen } from "@/components/auth/centered";

/**
 * The error boundary for every screen. Rendered inside the root layout, so the
 * app's styles are available. Keeps one screen's fault from blanking the app.
 */
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("Error boundary:", error);
  }, [error]);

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
