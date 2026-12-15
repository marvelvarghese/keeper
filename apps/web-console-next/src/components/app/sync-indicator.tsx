"use client";

import * as React from "react";
import { CloudAlert, CloudOff, LoaderCircle } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { idleIndicator, indicatorLabel, syncStatus } from "@/lib/sync-status";

/** How long changes must be waiting before the spinner shows: typing online shows nothing. */
const SENDING_DELAY_MS = 1200;

/** The tooltip of the unsynced-changes icon. */
export function unsyncedLabel(count: number): string {
  return count === 1
    ? "Changes to 1 page couldn't be saved. They're kept on this device."
    : `Changes to ${count} pages couldn't be saved. They're kept on this device.`;
}

/**
 * The top bar's one quiet sync icon, left of the page actions (KN-2, design
 * §4): a cloud with a slash while offline, a small spinner while changes wait
 * for the server, nothing when everything is on the server. The state is
 * lib/sync-status.ts; its tooltip says how many pages have changes waiting.
 *
 * KN-4: when the server refused some changes (Unsynced changes), and nothing
 * else is showing, a cloud with a mark that opens them in Settings.
 */
export function SyncIndicator({ unsynced = 0, onOpenUnsynced }: { unsynced?: number; onOpenUnsynced?: () => void }) {
  const indicator = React.useSyncExternalStore(syncStatus.subscribe, syncStatus.getSnapshot, idleIndicator);
  const sending = indicator.state === "sending";
  const [showSending, setShowSending] = React.useState(false);
  React.useEffect(() => {
    if (!sending) {
      setShowSending(false);
      return;
    }
    const t = setTimeout(() => setShowSending(true), SENDING_DELAY_MS);
    return () => clearTimeout(t);
  }, [sending]);

  if (indicator.state === "idle" || (sending && !showSending)) {
    if (unsynced === 0 || !onOpenUnsynced) return null;
    const label = unsyncedLabel(unsynced);
    return (
      <Tooltip label={label}>
        <button
          type="button"
          onClick={onOpenUnsynced}
          aria-label={label}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-faint transition-colors hover:bg-hover hover:text-foreground md:h-7 md:w-7"
        >
          <CloudAlert className="h-4 w-4" aria-hidden />
        </button>
      </Tooltip>
    );
  }
  const label = indicatorLabel(indicator);
  return (
    <Tooltip label={label}>
      <span
        role="status"
        aria-label={label}
        tabIndex={0}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-faint md:h-7 md:w-7"
      >
        {indicator.state === "offline" ? (
          <CloudOff className="h-4 w-4" aria-hidden />
        ) : (
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
        )}
      </span>
    </Tooltip>
  );
}
