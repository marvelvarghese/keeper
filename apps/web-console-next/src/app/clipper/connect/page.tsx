import type { Metadata } from "next";
import { ClipperConnectScreen } from "@/components/clipper/clipper-connect-screen";

export const metadata: Metadata = { title: "Connect Web Clipper", referrer: "no-referrer" };

/** Where the web clipper's Connect opens (KU-8). */
export default function ClipperConnectPage() {
  return <ClipperConnectScreen />;
}
