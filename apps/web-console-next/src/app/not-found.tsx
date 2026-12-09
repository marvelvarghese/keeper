import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CenteredScreen } from "@/components/auth/centered";

export const metadata: Metadata = { title: "Page not found" };

/**
 * Every address the app does not know. No session hooks: it may be reached
 * signed out, and `/` sorts out where the visitor belongs.
 */
export default function NotFound() {
  return (
    <CenteredScreen heading="Page not found">
      <Button asChild className="w-full">
        <Link href="/">Back to Home</Link>
      </Button>
    </CenteredScreen>
  );
}
