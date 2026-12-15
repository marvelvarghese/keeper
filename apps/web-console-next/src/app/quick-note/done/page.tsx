import type { Metadata } from "next";

export const metadata: Metadata = { title: "Quick note" };

/**
 * Where a saved quick note goes (keeper-offline KN-6). The desktop app closes
 * its window on this address before it loads; this page is only seen if
 * something else opens it.
 */
export default function QuickNoteDonePage() {
  return (
    <main className="p-4">
      <p className="text-sm text-muted-foreground">Saved. You can close this window.</p>
    </main>
  );
}
