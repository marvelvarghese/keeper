"use client";

import * as React from "react";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { SessionProvider, useSession } from "@/lib/session";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setAppConfig, type AppConfig } from "@/lib/app-config";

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
  return new QueryClient({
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
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <CacheResetOnAuthChange />
          <ToastProvider>
            <TooltipProvider delayDuration={400}>{children}</TooltipProvider>
          </ToastProvider>
        </SessionProvider>
      </QueryClientProvider>
    </NextThemesProvider>
  );
}
