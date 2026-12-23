"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Mic, Square } from "lucide-react";
import type { VocabularyResponse } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { useMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { Tooltip } from "@/components/ui/tooltip";
import { isDesktopApp } from "@/lib/desktop";
import { Dictation, DICTATION_HINT, dictationText, HoldKeys, type DictationState } from "@/lib/dictation";
import { insertDictated, type Editor } from "@/lib/dictation-insert";
import { nativeAudioStatus, tauriBridge } from "@/lib/meetings/native-capture";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/cn";

/**
 * KY-4: voice typing. A microphone at the foot of the page, and Ctrl+Shift+Space
 * held while speaking. Only in a desktop app that can; nothing shows elsewhere.
 */
export function DictationControl({ editor, root, orgId }: { editor: Editor; root: HTMLElement | null; orgId: string }) {
  const [offered, setOffered] = React.useState(false);
  React.useEffect(() => {
    if (!isDesktopApp()) return;
    let alive = true;
    void nativeAudioStatus().then((status) => {
      if (alive) setOffered(status?.dictation === true);
    });
    return () => {
      alive = false;
    };
  }, []);
  return offered ? <Offered editor={editor} root={root} orgId={orgId} /> : null;
}

function Offered({ editor, root, orgId }: { editor: Editor; root: HTMLElement | null; orgId: string }) {
  const { client } = useSession();
  const { openSettings } = useFrame();
  const prefs = useMeetingPrefs(orgId).data;
  const vocabulary = useQuery<VocabularyResponse>({
    queryKey: qk.meetingVocabulary(orgId),
    queryFn: () => client.meetings.prefs.getVocabulary(orgId),
    staleTime: 5 * 60_000,
  }).data;
  const hints = React.useRef<{ language: string | null; terms: string[] }>({ language: null, terms: [] });
  hints.current = { language: prefs?.prefs.language ?? null, terms: [...(vocabulary?.own ?? []), ...(vocabulary?.workspace ?? [])] };

  const [state, setState] = React.useState<DictationState>({ is: "idle" });
  const dictation = React.useRef<Dictation | null>(null);
  // Whether the member ever put the cursor in this page.
  const placed = React.useRef(false);

  React.useEffect(() => {
    const bridge = tauriBridge();
    if (!bridge) return;
    const mine = new Dictation({
      bridge,
      hints: () => hints.current,
      insert: (text) => insertDictated(editor, text, placed.current),
      onState: setState,
    });
    dictation.current = mine;
    // Loaded again or left for another site, the page is not told to clean up.
    const leave = () => mine.close();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      dictation.current = null;
      mine.close();
    };
  }, [editor]);

  React.useEffect(() => {
    if (!root) return;
    const keys = new HoldKeys({ start: () => void dictation.current?.start(), stop: () => void dictation.current?.stop() });
    const inPage = () => editor.isFocused();
    const onFocus = () => {
      if (inPage()) placed.current = true;
    };
    const onDown = (e: KeyboardEvent) => {
      const escape = e.key === "Escape" && dictation.current?.active;
      if (escape) {
        keys.dropped();
        dictation.current?.cancel();
      }
      if (!escape && !keys.down(e, inPage())) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onUp = (e: KeyboardEvent) => keys.up(e);
    const onBlur = () => keys.lost();
    onFocus();
    root.addEventListener("focusin", onFocus);
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      root.removeEventListener("focusin", onFocus);
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [editor, root]);

  const text = dictationText(state);
  const listening = state.is === "listening" || state.is === "opening";
  const label = listening ? "Stop and write it down" : "Speak to type";
  return (
    <div className="pointer-events-none sticky bottom-4 z-10 mt-2 flex items-center justify-end gap-2">
      <div role="status" className="min-w-0">
        {text ? (
          <span className="pointer-events-auto flex items-center gap-2 rounded-full border border-border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-sm">
            {text}
            {state.is === "problem" && state.problem === "no-model" ? (
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => openSettings("meetings")}>
                Get it in Settings
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      <Tooltip label={label} shortcut={listening ? "" : `hold ${DICTATION_HINT}`} side="top">
        <button
          type="button"
          aria-label={label}
          // Not `disabled`, which would take the focus from who pressed it.
          aria-disabled={state.is === "working"}
          // The cursor stays where the text is to go.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void (state.is === "working" ? undefined : listening ? dictation.current?.stop() : dictation.current?.start())}
          className={cn(
            "pointer-events-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-sm hover:bg-hover hover:text-foreground aria-disabled:opacity-60",
            listening && "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive hover:text-destructive-foreground",
          )}
        >
          {state.is === "working" ? <Loader2 size={16} className="animate-spin" aria-hidden /> : listening ? <Square size={12} fill="currentColor" aria-hidden /> : <Mic size={16} aria-hidden />}
        </button>
      </Tooltip>
    </div>
  );
}
