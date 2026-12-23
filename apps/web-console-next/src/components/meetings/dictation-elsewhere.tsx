"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type { VocabularyResponse } from "@saas/contracts/meetings";
import type { AuthUser } from "@saas/contracts/auth";
import { useFrame } from "@/components/app/frame-context";
import { useToast } from "@/components/ui/toast";
import { isDesktopApp, isMobileShell } from "@/lib/desktop";
import { dictationElsewhere, saidAsMarkdown } from "@/lib/dictation-elsewhere";
import { readDictationPage } from "@/lib/local-state";
import { DICTATION_SAID_EVENT, tauriBridge } from "@/lib/meetings/native-capture";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useMeetingPrefs } from "./use-meeting-prefs";

/**
 * KY-5, mounted once in the frame: tells the desktop app the member's language
 * and names, and keeps what they dictated into other apps in the page they
 * chose, if they chose one.
 */
export function DictationElsewhere() {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => {
    if (!isDesktopApp() || isMobileShell()) return;
    void dictationElsewhere(tauriBridge()).then((status) => setOn(status !== null));
  }, []);
  return on ? <Listening /> : null;
}

function Listening() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const me = useQuery<AuthUser>({ queryKey: qk.profile(), enabled: false }).data?.id;
  const language = useMeetingPrefs(workspace.id).data?.prefs.language ?? null;
  const vocabulary = useQuery<VocabularyResponse>({
    queryKey: qk.meetingVocabulary(workspace.id),
    queryFn: () => client.meetings.prefs.getVocabulary(workspace.id),
    staleTime: 5 * 60_000,
  }).data;
  React.useEffect(() => {
    void dictationElsewhere(tauriBridge(), { language, terms: [...(vocabulary?.own ?? []), ...(vocabulary?.workspace ?? [])] });
  }, [language, vocabulary]);

  const keep = React.useRef<(text: string) => void>(() => undefined);
  keep.current = (text) => {
    const page = me ? readDictationPage(me) : null;
    if (!page || !text) return;
    void client.pages.appendMarkdown(page.orgId, page.pageId, { markdown: saidAsMarkdown(text) }).catch(() => toast("Couldn't keep what you dictated in its page"));
  };
  React.useEffect(() => {
    let off: (() => Promise<void>) | null = null;
    let gone = false;
    void tauriBridge()
      ?.listen<{ text: string; pasted: boolean }>(DICTATION_SAID_EVENT, ({ text }) => keep.current(text))
      .then((stop) => {
        if (gone) void stop();
        else off = stop;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      void off?.();
    };
  }, []);
  return null;
}
