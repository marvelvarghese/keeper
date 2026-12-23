"use client";

import * as React from "react";
import { Share } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { appName } from "@/lib/app-config";
import { installStore, type InstallState } from "@/lib/install";
import { APPLE_TOUCH_ICON } from "@/lib/web-manifest";

const noop = () => () => {};

/** This browser's install state (src/lib/install.ts); "none" on the server. */
export function useInstallState(): InstallState {
  const store = installStore();
  return React.useSyncExternalStore(
    store ? store.subscribe : noop,
    () => (store ? store.getState() : "none"),
    () => "none",
  );
}

/** Chromium's install dialog, from the stashed `beforeinstallprompt`. */
export function promptInstall(): void {
  void installStore()?.prompt();
}

/** iOS Safari: the icon and one line, no paragraph (design §7). */
export function IosInstallSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const name = appName();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="max-w-[320px] justify-items-center gap-3 pt-7 text-center">
        <img src={APPLE_TOUCH_ICON} alt="" width={56} height={56} className="rounded-[13px]" />
        <DialogTitle className="text-base font-semibold">Install {name}</DialogTitle>
        <p className="text-sm text-muted-foreground">
          Tap Share <Share className="inline h-4 w-4 align-[-3px]" aria-label="Share" />, then Add to Home Screen
        </p>
      </DialogContent>
    </Dialog>
  );
}
