"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Ellipsis, Plus } from "lucide-react";
import type { PublicApiKey } from "@saas/contracts/api-keys";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { formatLastUsed } from "@/lib/agents";
import {
  expiresAtOf,
  expiryLabel,
  expiryText,
  KEY_ACCESS,
  KEY_ACCESS_LABELS,
  KEY_EXPIRY_DAYS,
  KEY_ROLES,
  keyAccessLabel,
  type KeyAccess,
} from "@/lib/api-keys";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useApiKeys } from "./use-api-keys";

const GUIDE_URL = "https://github.com/marvelvarghese/keeper/blob/main/docs/api/README.md";

/** Settings → API keys (KU-2): shown to owners and admins. */
export function ApiKeysSection() {
  const { workspace } = useFrame();
  const { client, target } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const keysQuery = useApiKeys(orgId);
  const keys = keysQuery.data ?? [];
  const [createOpen, setCreateOpen] = React.useState(false);
  const [revoking, setRevoking] = React.useState<PublicApiKey | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: qk.apiKeys(orgId) });

  const revoke = async () => {
    if (!revoking) return;
    try {
      await client.apiKeys.revoke(orgId, revoking.id);
      await refresh();
      toast("Key revoked");
    } catch {
      toast("Couldn't revoke that key");
    } finally {
      setRevoking(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          Let a script read and write this workspace.{" "}
          <a href={GUIDE_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
            Guide
          </a>{" "}
          ·{" "}
          <a
            href={`${target.url.replace(/\/+$/, "")}/v1/openapi.json`}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-foreground"
          >
            OpenAPI
          </a>
        </p>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          New key
        </Button>
      </div>

      {keysQuery.isLoading ? (
        <div className="space-y-2.5 pt-2" aria-busy>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : keysQuery.error ? (
        <p className="text-sm text-faint">Couldn&apos;t load the API keys.</p>
      ) : keys.length === 0 ? (
        <p className="rounded-md border border-border/70 px-4 py-4 text-sm text-faint">No API keys</p>
      ) : (
        <ul className="divide-y divide-border/70 border-y border-border/70" aria-label="API keys">
          {keys.map((key) => (
            <li key={key.id} className="flex items-center gap-3 py-3 text-sm">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="truncate font-medium text-foreground">{key.label}</span>
                  <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{key.prefix}…</code>
                </div>
                <p className="text-xs text-muted-foreground">
                  {[
                    keyAccessLabel(key.servicePrincipal.role),
                    key.lastUsedAt ? `Used ${formatLastUsed(key.lastUsedAt).toLowerCase()}` : "Never used",
                    expiryText(key),
                  ].join(" · ")}
                </p>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`Actions for ${key.label}`}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover touch:h-10 touch:w-10"
                >
                  <Ellipsis className="h-4 w-4" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem destructive onSelect={() => setRevoking(key)}>
                    Revoke
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}

      <NewKeyDialog open={createOpen} onOpenChange={setCreateOpen} orgId={orgId} onCreated={() => void refresh()} />

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke “${revoking?.label ?? ""}”?`}
        description="Anything using this key stops working within a minute. This can't be undone."
        confirmLabel="Revoke"
        onConfirm={revoke}
      />
    </div>
  );
}

function NewKeyDialog({
  open,
  onOpenChange,
  orgId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  onCreated: () => void;
}) {
  const { client } = useSession();
  const { toast } = useToast();
  const [label, setLabel] = React.useState("");
  const [access, setAccess] = React.useState<KeyAccess>("read");
  const [days, setDays] = React.useState<number | null>(90);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);

  // The secret lives in this dialog's state only, and goes when it closes.
  React.useEffect(() => {
    if (open) return;
    setLabel("");
    setAccess("read");
    setDays(90);
    setError(null);
    setSecret(null);
    setCopied(false);
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = label.trim();
    if (!name) {
      setError("Give the key a label");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const expiresAt = expiresAtOf(days);
      const res = await client.apiKeys.create(orgId, { label: name, role: KEY_ROLES[access], ...(expiresAt ? { expiresAt } : {}) });
      setSecret(res.apiKey.secret);
      onCreated();
    } catch {
      setError("Couldn't create the key. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const copy = async () => {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      toast("Key copied");
    } catch {
      toast("Couldn't copy. Select the key and copy it.");
    }
  };

  return (
    // Not while the key is being made: its secret would come back to a closed dialog.
    <Dialog open={open} onOpenChange={(next) => (next || !submitting) && onOpenChange(next)}>
      <DialogContent
        className="w-[min(440px,calc(100vw-24px))]"
        aria-describedby={undefined}
        // The key shows once: a stray click outside or Escape must not lose it.
        onEscapeKeyDown={(e) => {
          if (secret) e.preventDefault();
        }}
        onInteractOutside={(e) => {
          if (secret) e.preventDefault();
        }}
      >
        <DialogTitle className="text-base font-semibold">{secret ? "Copy your key" : "New API key"}</DialogTitle>
        {secret ? (
          <div className="space-y-4 pt-1">
            <p className="text-sm text-muted-foreground">You won&apos;t see this key again.</p>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                aria-label="API key"
                value={secret}
                className="font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button type="button" size="sm" variant="secondary" className="shrink-0" onClick={() => void copy()}>
                {copied ? <Check className="mr-1 h-3.5 w-3.5" aria-hidden /> : <Copy className="mr-1 h-3.5 w-3.5" aria-hidden />}
                Copy
              </Button>
            </div>
            <div className="flex justify-end pt-1">
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4 pt-1">
            <div className="space-y-1.5">
              <label htmlFor="api-key-label" className="text-xs font-medium text-muted-foreground">
                Label
              </label>
              <Input
                id="api-key-label"
                autoFocus
                maxLength={80}
                placeholder="Nightly export"
                value={label}
                aria-invalid={error !== null && !label.trim()}
                onChange={(e) => {
                  setLabel(e.target.value);
                  setError(null);
                }}
              />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">Access</legend>
              <div className="grid grid-cols-2 gap-2">
                {KEY_ACCESS.map((value) => (
                  <label
                    key={value}
                    className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-selected"
                  >
                    <input type="radio" name="api-key-access" value={value} checked={access === value} onChange={() => setAccess(value)} />
                    <span>{KEY_ACCESS_LABELS[value]}</span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-faint">Every page open to the workspace, and restricted pages shared with the key.</p>
            </fieldset>
            <div className="space-y-1.5">
              <label htmlFor="api-key-expiry" className="text-xs font-medium text-muted-foreground">
                Expires
              </label>
              <select
                id="api-key-expiry"
                value={days ?? ""}
                onChange={(e) => setDays(e.target.value ? Number(e.target.value) : null)}
                className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground focus:border-primary focus:outline-none"
              >
                {KEY_EXPIRY_DAYS.map((d) => (
                  <option key={d ?? "never"} value={d ?? ""}>
                    {expiryLabel(d)}
                  </option>
                ))}
              </select>
            </div>
            {error ? (
              <p role="alert" className="text-xs text-destructive-strong">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={submitting}>
                Create key
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
