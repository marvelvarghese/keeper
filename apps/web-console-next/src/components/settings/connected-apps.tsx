"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicDelegatedSession } from "@saas/contracts/auth";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { formatLastUsed } from "@/lib/agents";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

/** KU-8: the apps signed in as this person, each with a session of its own. */
export function ConnectedApps() {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [target, setTarget] = React.useState<PublicDelegatedSession | null>(null);
  const [open, setOpen] = React.useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: qk.connectedApps(),
    queryFn: async () => (await client.auth.listDelegatedSessions()).sessions,
  });

  const revoke = async () => {
    if (!target) return;
    try {
      await client.auth.revokeDelegatedSession(target.id);
      toast(`${target.label} disconnected`);
    } catch {
      toast(`Couldn't disconnect ${target.label}`);
    }
    await qc.invalidateQueries({ queryKey: qk.connectedApps() });
  };

  if (isLoading) return <Skeleton className="h-10 w-full max-w-[400px]" />;
  if (error) return <p className="text-faint">Couldn&apos;t load your connected apps.</p>;
  if (!data || data.length === 0) return <p className="text-faint">None</p>;
  return (
    <>
      <ul className="max-w-[400px] divide-y divide-border/70 border-y border-border/70" aria-label="Connected apps">
        {data.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-4 py-2.5">
            <div className="min-w-0">
              <div className="truncate font-medium">{s.label}</div>
              <div className="text-xs text-muted-foreground">
                Connected {new Date(s.createdAt).toLocaleDateString()} · Used {formatLastUsed(s.lastUsedAt).toLowerCase()}
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Disconnect ${s.label}`}
              onClick={() => {
                setTarget(s);
                setOpen(true);
              }}
            >
              Disconnect
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Disconnect ${target?.label ?? ""}?`}
        description="It is signed out within half a minute. What it saved stays."
        confirmLabel="Disconnect"
        onConfirm={revoke}
      />
    </>
  );
}
