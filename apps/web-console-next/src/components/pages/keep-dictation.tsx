"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Mic } from "lucide-react";
import type { AuthUser } from "@saas/contracts/auth";
import { useFrame } from "@/components/app/frame-context";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/toast";
import { dictationElsewhere } from "@/lib/dictation-elsewhere";
import { readDictationPage, writeDictationPage } from "@/lib/local-state";
import { tauriBridge } from "@/lib/meetings/native-capture";
import { qk } from "@/lib/query-keys";

/** KY-5: keep what the member dictates into other apps in this page too. Only where that is turned on. */
export function KeepDictationItem({ pageId }: { pageId: string }) {
  const { workspace } = useFrame();
  const { toast } = useToast();
  const me = useQueryClient().getQueryData<AuthUser>(qk.profile())?.id;
  const [on, setOn] = React.useState(false);
  React.useEffect(() => {
    void dictationElsewhere(tauriBridge()).then((status) => setOn(status?.on === true));
  }, []);
  if (!on || !me) return null;
  const here = readDictationPage(me)?.pageId === pageId;
  return (
    <DropdownMenuItem
      role="menuitemcheckbox"
      aria-checked={here}
      onSelect={() => {
        writeDictationPage(me, here ? null : { orgId: workspace.id, pageId });
        toast(here ? "What you dictate is no longer kept in a page" : "What you dictate into other apps is kept here too");
      }}
    >
      <Mic aria-hidden />
      <span className="flex-1">Keep what I dictate here</span>
      {here ? <Check className="!text-foreground" aria-label="On" /> : null}
    </DropdownMenuItem>
  );
}
