import { Suspense } from "react";
import { AppFrame } from "@/components/app/app-frame";

// Everything under /w/<workspace> renders inside the frame. The frame reads
// the address (`?settings=…`), which wants a Suspense boundary.
export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense>
      <AppFrame>{children}</AppFrame>
    </Suspense>
  );
}
