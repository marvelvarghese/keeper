"use client";

import * as React from "react";
import { recoverInBrowser } from "@/lib/chunk-recovery";

/**
 * Last-resort boundary for errors in the root layout itself. It replaces the
 * whole document, so it can't rely on the app's CSS or providers: its few
 * styles are inline, light or dark by the system.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("Global error boundary:", error);
    // A chunk a deploy removed (KP-22): reload once into the new build.
    void recoverInBrowser(error);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <style>{`
          body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
            background: #fff; color: #37352f; font: 14px/1.5 ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
          h1 { margin: 0 0 16px; font-size: 22px; font-weight: 600; }
          button { height: 32px; padding: 0 12px; border: 0; border-radius: 6px; background: #2f6feb; color: #fff; font: inherit; font-weight: 500; cursor: pointer; }
          @media (prefers-color-scheme: dark) {
            body { background: #191919; color: rgba(255,255,255,0.81); }
            button { background: #5b8def; color: #191919; }
          }
        `}</style>
        <div style={{ width: "100%", maxWidth: 320 }}>
          <h1>Something went wrong</h1>
          <button type="button" onClick={() => reset()}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
