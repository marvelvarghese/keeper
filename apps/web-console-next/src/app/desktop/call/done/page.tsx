import type { Metadata } from "next";

export const metadata: Metadata = { title: "Call noticed" };

/**
 * Where the call prompt's answer goes (keeper-meetings KG-20). The desktop
 * app closes the prompt on this address before it loads; this page is only
 * seen if something else opens it.
 */
export default function CallPromptDonePage() {
  return (
    <main className="p-4">
      <p className="text-sm text-muted-foreground">You can close this window.</p>
    </main>
  );
}
