import type { Metadata } from "next";
import { OAuthCallback } from "@/components/auth/oauth-callback";

export const metadata: Metadata = { title: "Log in" };

export default function OAuthCallbackPage() {
  return <OAuthCallback />;
}
