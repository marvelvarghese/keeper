import type { Metadata } from "next";
import { InviteScreen } from "@/components/auth/invite-screen";

// The address holds a secret: keep it out of referrers and search indexes.
export const metadata: Metadata = {
  title: "Join a workspace",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function InvitePage() {
  return <InviteScreen />;
}
