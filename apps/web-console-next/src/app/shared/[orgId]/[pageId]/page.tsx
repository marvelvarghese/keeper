import type { Metadata } from "next";
import { SharedLinkScreen } from "@/components/auth/shared-link-screen";

// KS-8: the link a share email carries (`<APP_ORIGIN>/shared/<org>/<page>`).
export const metadata: Metadata = {
  title: "Shared page",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function SharedLinkPage() {
  return <SharedLinkScreen />;
}
