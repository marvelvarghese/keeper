import type { Metadata } from "next";
import { Suspense } from "react";
import { ConnectScreen } from "@/components/connect/connect-screen";

export const metadata: Metadata = { title: "Connect agent" };

export default function ConnectPage() {
  return (
    <Suspense>
      <ConnectScreen />
    </Suspense>
  );
}
