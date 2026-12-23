"use client";

import * as React from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { isDesktopApp, isMobileShell, shellPlatform } from "@/lib/desktop";
import { DICTATION_HINT } from "@/lib/dictation";
import { dictationElsewhere, type ElsewhereStatus } from "@/lib/dictation-elsewhere";
import { tauriBridge } from "@/lib/meetings/native-capture";
import { Field } from "./field";

/**
 * KY-5: voice typing into other apps, off until the member turns it on. On a
 * Mac the reason for Accessibility is said first, and macOS asks after. Nothing
 * shows outside a desktop app that can.
 */
export function DictationElsewhereSettings() {
  const [status, setStatus] = React.useState<ElsewhereStatus | null>(null);
  const { toast } = useToast();
  const [explain, setExplain] = React.useState(false);

  React.useEffect(() => {
    if (!isDesktopApp() || isMobileShell()) return;
    let alive = true;
    const read = () =>
      void dictationElsewhere(tauriBridge()).then((s) => {
        if (alive) setStatus(s);
      });
    read();
    // The permission is given in another window.
    window.addEventListener("focus", read);
    return () => {
      alive = false;
      window.removeEventListener("focus", read);
    };
  }, []);

  if (!status) return null;
  // Without a word of which system it is, the reason is said anyway.
  const explains = shellPlatform() !== "windows" && !status.permitted;
  const turn = async (on: boolean) => {
    const next = await dictationElsewhere(tauriBridge(), { on });
    if (next) setStatus(next);
    else toast("Couldn't save that setting");
  };
  return (
    <Field label="Dictate into other apps">
      <p className="mb-2 text-sm text-muted-foreground">
        Hold {DICTATION_HINT} in any app, speak, and let go: the words are pasted at the cursor and your clipboard is put back. Nothing is
        pasted into a password field Memorize can tell; a terminal&apos;s password question is not one. The sound stays on this computer and is not kept. To keep the words in a page too, choose &ldquo;Keep what I dictate here&rdquo; in that page&apos;s menu.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="h-4 w-4"
          checked={status.on}
          onChange={(e) => {
            if (e.target.checked && explains) setExplain(true);
            else void turn(e.target.checked);
          }}
        />
        Dictate into other apps on this computer
      </label>
      {status.on && !status.permitted ? (
        <p role="status" className="mt-2 text-sm">
          Nothing is written yet: allow Memorize in System Settings › Privacy &amp; Security › Accessibility.
        </p>
      ) : null}
      {status.on && status.taken ? (
        <p role="status" className="mt-2 text-sm">
          Another app uses {DICTATION_HINT}, so it does nothing here. Turn it off there, then switch this off and on again.
        </p>
      ) : null}
      <ConfirmDialog
        open={explain}
        onOpenChange={setExplain}
        title="Allow Memorize to write in other apps?"
        description="macOS calls this Accessibility, and asks next. Memorize uses it only to press ⌘V where your cursor is, after you spoke. You can take it back at any time."
        confirmLabel="Continue"
        onConfirm={() => {
          setExplain(false);
          void turn(true);
        }}
      />
    </Field>
  );
}
