"use client";

import * as React from "react";
import { useToast } from "@/components/ui/toast";
import { appName } from "@/lib/app-config";
import { CALL_PROMPT_PATH } from "@/lib/desktop";
import { installStore } from "@/lib/install";
import { registerServiceWorker } from "@/lib/sw-register";
import { createUpdater, watchForUpdate } from "@/lib/sw-update";

/** How often a long-open tab asks for a new version, besides on each return to it. */
const UPDATE_CHECK_MS = 60 * 60 * 1000;

/**
 * Registers the service worker (production only, KN-2) and, when a deploy's
 * new worker is installed and waiting, says "A new version of <product> is
 * ready" with Reload (KN-5, src/lib/sw-update.ts). Also starts the install
 * store early, so Chromium's `beforeinstallprompt` is kept for the workspace
 * menu's "Install app" (src/lib/install.ts).
 */
export function UpdatePrompt() {
  const { toast } = useToast();

  React.useEffect(() => {
    installStore();
    let stop: (() => void) | null = null;
    let cancelled = false;
    const onVisible = (registration: ServiceWorkerRegistration) => () => {
      if (document.visibilityState === "visible") registration.update().catch(() => {});
    };
    let visibility: (() => void) | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    void registerServiceWorker().then((registration) => {
      if (!registration || cancelled) return;
      const container = navigator.serviceWorker;
      const updater = createUpdater(container, () => window.location.reload());
      stop = watchForUpdate(registration, container, () => {
        // KG-20: the desktop app's call prompt is a 380 × 176 window; a
        // toast would cover its buttons. The main window says it.
        if (window.location.pathname.startsWith(CALL_PROMPT_PATH)) return;
        toast(`A new version of ${appName()} is ready`, {
          persistent: true,
          action: { label: "Reload", onSelect: () => updater.apply(registration) },
        });
      });
      visibility = onVisible(registration);
      document.addEventListener("visibilitychange", visibility);
      timer = setInterval(() => registration.update().catch(() => {}), UPDATE_CHECK_MS);
    });

    return () => {
      cancelled = true;
      stop?.();
      if (visibility) document.removeEventListener("visibilitychange", visibility);
      if (timer) clearInterval(timer);
    };
  }, [toast]);

  return null;
}
