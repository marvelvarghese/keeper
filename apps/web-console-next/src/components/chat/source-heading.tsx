"use client";

import * as React from "react";
import { useFrame } from "@/components/app/frame-context";
import { useSketch } from "@/components/pages/use-sketch";
import { headingOf } from "@/lib/search-preview";

/** The heading a source's words are under (KL-4), once its page has been read. */
export function SourceHeading({ pageId, blockId }: { pageId: string; blockId: string }) {
  const { workspace } = useFrame();
  const { lines } = useSketch(workspace.id, pageId, null);
  const heading = React.useMemo(() => (lines ? headingOf(lines, blockId) : null), [lines, blockId]);
  return heading ? <span className="font-normal text-muted-foreground">, {heading}</span> : null;
}
