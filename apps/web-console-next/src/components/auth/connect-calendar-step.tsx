"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useCalendarAccounts, useConnectCalendar } from "@/components/meetings/use-calendar";
import { CALENDAR_NAMES } from "@/components/settings/calendar-section";
import { Button } from "@/components/ui/button";
import { workspaceHomePath } from "@/lib/routes";
import { CenteredScreen, CenteredSkeleton } from "./centered";

/**
 * First-run setup, after naming the workspace (KG-30): connect a calendar so
 * Home can show today's meetings and the day brief, or skip it. Where no
 * calendar provider is set up, it goes straight to Home.
 */
export function ConnectCalendarStep({ orgId, slug }: { orgId: string; slug: string }) {
  const router = useRouter();
  const { connect, connecting } = useConnectCalendar(orgId);
  const accounts = useCalendarAccounts(orgId, connecting ? 2000 : false);
  const home = React.useCallback(() => router.replace(workspaceHomePath(slug)), [router, slug]);

  const available = accounts.data?.available ?? [];
  const nothingToConnect = accounts.isError || (accounts.data !== undefined && available.length === 0);
  React.useEffect(() => {
    if (nothingToConnect) home();
  }, [nothingToConnect, home]);

  if (accounts.isLoading || nothingToConnect) return <CenteredSkeleton />;

  return (
    <CenteredScreen heading="Connect your calendar">
      <p className="text-sm text-muted-foreground">
        Keeper shows today&apos;s meetings on Home, writes your day around them, and opens a notepad when one starts. It only
        reads your events: it never changes your calendar or joins your calls.
      </p>
      <div className="mt-5 space-y-2">
        {available.map((p) => (
          <Button
            key={p}
            className="w-full"
            variant="secondary"
            loading={connecting}
            onClick={async () => {
              if (await connect(p)) home();
            }}
          >
            Connect {CALENDAR_NAMES[p]}
          </Button>
        ))}
      </div>
      {connecting ? (
        <p className="mt-2 text-sm text-muted-foreground" role="status">
          Finish in the window that opened. This moves on by itself.
        </p>
      ) : null}
      <Button variant="quiet" className="mt-2 w-full" disabled={connecting} onClick={home}>
        Skip for now
      </Button>
      <p className="mt-4 text-xs text-faint">You can connect one later in Settings, under Meetings and calendars.</p>
    </CenteredScreen>
  );
}
