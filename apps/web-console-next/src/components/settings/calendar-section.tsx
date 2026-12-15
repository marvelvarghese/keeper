"use client";

import * as React from "react";
import type { CalendarProviderId } from "@saas/contracts/calendar";
import { useFrame } from "@/components/app/frame-context";
import { useCalendarAccounts, useConnectCalendar, useDisconnectCalendar } from "@/components/meetings/use-calendar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "./field";

export const CALENDAR_NAMES: Record<CalendarProviderId, string> = { google: "Google Calendar", microsoft: "Microsoft 365" };

/**
 * Settings → My account → Calendar (keeper-meetings KG-15). The member's own
 * calendar, read-only: Today lists its meetings and offers to take notes and
 * record when one starts. Hidden where no provider is set up.
 */
export function CalendarSection() {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const { connect, connecting } = useConnectCalendar(orgId);
  const accounts = useCalendarAccounts(orgId, connecting ? 2000 : false);
  const disconnect = useDisconnectCalendar(orgId);
  const [confirm, setConfirm] = React.useState<CalendarProviderId | null>(null);

  const available = accounts.data?.available ?? [];
  const connected = (accounts.data?.accounts ?? []).filter((a) => a.status === "active");
  if (accounts.isLoading || (available.length === 0 && connected.length === 0)) return null;

  return (
    <Field label="Calendar">
      <p className="mb-3 text-sm text-muted-foreground">
        See today&apos;s meetings on Home, and take notes on one in a click. Keeper only reads your events: it never
        changes your calendar or joins your calls.
      </p>
      <ul className="mb-3 space-y-2">
        {connected.map((a) => (
          <li key={a.provider} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="h-2 w-2 rounded-full bg-primary" aria-hidden />
            <span className="font-medium">{CALENDAR_NAMES[a.provider]}</span>
            {a.accountEmail ? <span className="text-muted-foreground">{a.accountEmail}</span> : null}
            <Button size="sm" variant="quiet" className="ml-auto" onClick={() => setConfirm(a.provider)}>
              Disconnect
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {available
          .filter((p) => !connected.some((a) => a.provider === p))
          .map((p) => (
            <Button key={p} size="sm" variant="secondary" loading={connecting} onClick={() => void connect(p)}>
              Connect {CALENDAR_NAMES[p]}
            </Button>
          ))}
      </div>
      {connecting ? (
        <p className="mt-2 text-sm text-muted-foreground" role="status">
          Finish in the window that opened. This updates by itself.
        </p>
      ) : null}
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? null : setConfirm(null))}
        title={`Disconnect ${confirm ? CALENDAR_NAMES[confirm] : "the calendar"}?`}
        description="Keeper deletes its access to your calendar. Meetings you already made from events stay as they are."
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (confirm) await disconnect(confirm);
          setConfirm(null);
        }}
      />
    </Field>
  );
}
