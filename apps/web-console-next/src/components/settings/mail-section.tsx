"use client";

import * as React from "react";
import type { MailProviderId } from "@saas/contracts/mail";
import { useFrame } from "@/components/app/frame-context";
import { useDisconnectMail, useMailAccounts } from "@/components/meetings/use-mail";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MAIL_NAMES } from "@/lib/mail";
import { Field } from "./field";

/** KX-3: the member's own mail, once they connected it to send a follow-up. It is connected there, and ended here. */
export function MailSection() {
  const { workspace } = useFrame();
  const accounts = useMailAccounts(workspace.id);
  const disconnect = useDisconnectMail(workspace.id);
  const [confirm, setConfirm] = React.useState<MailProviderId | null>(null);
  const connected = (accounts.data?.accounts ?? []).filter((a) => a.status === "active");
  if (connected.length === 0) return null;
  return (
    <Field label="Mail">
      <p className="mb-3 text-sm text-muted-foreground">For follow-ups you press Send on. Keeper can&apos;t read your mail, and sends nothing by itself.</p>
      <ul className="space-y-2">
        {connected.map((a) => (
          <li key={a.provider} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="h-2 w-2 rounded-full bg-primary" aria-hidden />
            <span className="font-medium">{MAIL_NAMES[a.provider]}</span>
            {a.address ? <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{a.address}</span> : null}
            <Button size="sm" variant="quiet" className="ml-auto" aria-label={`Disconnect ${MAIL_NAMES[a.provider]}`} onClick={() => setConfirm(a.provider)}>
              Disconnect
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        title={`Disconnect ${confirm ? MAIL_NAMES[confirm] : "your mail"}?`}
        description="Keeper deletes its permission to send. Your drafts stay."
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (confirm) await disconnect(confirm);
          setConfirm(null);
        }}
      />
    </Field>
  );
}
