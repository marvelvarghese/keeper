"use client";

import * as React from "react";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider, type PersistedClient } from "@tanstack/react-query-persist-client";
import { readStoredToken, SessionProvider, useSession } from "@/lib/session";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { appConfig, setAppConfig, type AppConfig } from "@/lib/app-config";
import {
  createOfflinePersister,
  isStoredQuery,
  OFFLINE_CACHE_BUSTER,
  OFFLINE_CACHE_MAX_AGE_MS,
  readOfflineAccount,
} from "@/lib/offline-cache";
import { UpdatePrompt } from "@/components/app/update-prompt";
import { hasOverlayTitleBar, isMobileShell, PHONE_SHELL_CLASS } from "@/lib/desktop";
import { syncStatus } from "@/lib/sync-status";

const FINAL_CODES = new Set([
  "bad_request",
  "unauthenticated",
  "forbidden",
  "not_found",
  "conflict",
  "validation_failed",
  "precondition_failed",
  "unsupported",
]);

function makeQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        // Stale-while-revalidate: cached data paints instantly on navigation
        // and revalidates in the background. gcTime keeps it around between
        // visits. Conservative focus refetch to avoid surprise spinners.
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        // One retry for a blip. An answer the API gave on purpose (not found,
        // not signed in, not allowed) would only be given again.
        retry: (failures, error) => failures < 1 && !FINAL_CODES.has((error as { code?: string })?.code ?? ""),
      },
    },
  });
  // KN-2: what is kept on the device must outlive the in-memory cache, or a
  // page record unobserved for five minutes would be dropped from it too.
  for (const key of [["workspaces"], ["profile"], ["pages"]]) {
    client.setQueryDefaults(key, { gcTime: OFFLINE_CACHE_MAX_AGE_MS });
  }
  return client;
}

/** Whose device cache this browser may read: the person the stored token was seen to be. */
function offlineAccount(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return readOfflineAccount(window.localStorage, appConfig().storagePrefix, readStoredToken());
  } catch {
    return null;
  }
}

const persister = createOfflinePersister<PersistedClient>(offlineAccount);

const persistOptions = {
  persister,
  maxAge: OFFLINE_CACHE_MAX_AGE_MS,
  buster: OFFLINE_CACHE_BUSTER,
  dehydrateOptions: {
    shouldDehydrateQuery: isStoredQuery,
  },
  // KG-32: what was restored stays as long as it is stored, whether or not its
  // screen is opened; at the default five minutes it left the device too.
  hydrateOptions: { defaultOptions: { queries: { gcTime: OFFLINE_CACHE_MAX_AGE_MS } } },
};

/**
 * The browser's online state for the top bar's indicator (KN-2). The service
 * worker is registered by <UpdatePrompt> (KN-5), which needs the toasts.
 */
function OfflineWiring() {
  React.useEffect(() => {
    const update = () => syncStatus.setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return null;
}

/**
 * Clear the query cache when the auth token changes (login/logout/token swap)
 * so a new identity never reads the previous one's cached data.
 */
function CacheResetOnAuthChange() {
  const { token } = useSession();
  const qc = useQueryClient();
  const prev = React.useRef(token);
  React.useEffect(() => {
    if (prev.current !== token) {
      prev.current = token;
      qc.clear();
    }
  }, [token, qc]);
  return null;
}

/**
 * KG-13: inside the phone app the page covers the whole screen
 * (`viewport-fit=cover`), so `<html>` gets `keeper-phone` and globals.css pads
 * the safe area (status bar, home indicator) and shortens the full-height
 * frames to match. Browsers never get the class. The macOS app's window
 * without a title bar (KL-6) is marked in the same place.
 */
function PhoneShellClass() {
  React.useEffect(() => {
    if (isMobileShell()) document.documentElement.classList.add(PHONE_SHELL_CLASS);
    if (hasOverlayTitleBar()) document.documentElement.dataset.window = "overlay";
  }, []);
  // KL-6: where there is no menu (sign-in), the top of the page moves the window.
  return <div className="window-drag" data-tauri-drag-region aria-hidden />;
}

export function Providers({ config, children }: { config: AppConfig; children: React.ReactNode }) {
  // Install the runtime config the root layout resolved on the server
  // (saas-console-artifact CA1) before anything below reads it: the session's
  // state initializers pick the API target and storage keys from it on this
  // very render. Idempotent, so re-renders are harmless.
  setAppConfig(config);

  // One QueryClient for the app lifetime (survives re-renders, not re-created).
  const [queryClient] = React.useState(makeQueryClient);

  return (
    // The theme follows the system; light when the system does not say. A
    // choice made in Settings (Light / Dark) is remembered by next-themes.
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
        <SessionProvider>
          <PhoneShellClass />
          <CacheResetOnAuthChange />
          <OfflineWiring />
          <ToastProvider>
            <UpdatePrompt />
            <TooltipProvider delayDuration={400}>{children}</TooltipProvider>
          </ToastProvider>
        </SessionProvider>
      </PersistQueryClientProvider>
    </NextThemesProvider>
  );
}
