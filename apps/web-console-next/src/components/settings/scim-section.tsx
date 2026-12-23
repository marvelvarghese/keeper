"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { SCIM_LABEL_MAX, SCIM_TOKENS_MAX, type ListScimTokensResponse, type PublicScimToken } from "@saas/contracts/scim";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { formatLastUsed } from "@/lib/agents";
import { wrap } from "@/lib/api";
import { madeBy } from "@/lib/members";
import { qk } from "@/lib/query-keys";
import { scimBaseUrl } from "@/lib/scim";
import { useSession } from "@/lib/session";
import { useMembers } from "@/lib/use-members";
import { Field } from "./field";
import { SecretField } from "./secret-field";

/** KT-7: Settings → Security, the tokens the workspace's identity provider provisions people with. */
export function ScimSection() {
  const { workspace } = useFrame();
  const { client, target } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = qk.scimTokens(workspace.id);
  const query = useQuery<ListScimTokensResponse>({ queryKey: key, queryFn: () => client.scim.listTokens(workspace.id) });
  const [creating, setCreating] = React.useState(false);
  const [revoking, setRevoking] = React.useState<PublicScimToken | null>(null);
  const tokens = query.data?.tokens ?? [];
  const members = useMembers(workspace.id, tokens.length > 0).data;
  const full = tokens.length >= SCIM_TOKENS_MAX;

  const revoke = async () => {
    if (!revoking) return;
    try {
      await client.scim.revokeToken(workspace.id, revoking.id);
      toast("Token revoked");
    } catch {
      toast("Couldn't revoke that token");
    } finally {
      await qc.invalidateQueries({ queryKey: key });
      setRevoking(null);
    }
  };

  return (
    <section aria-label="SCIM provisioning" className="mt-8">
      <h3 className="text-sm font-semibold">SCIM provisioning</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Let your identity provider add people at your verified domains, take them out when they leave, and manage their groups. It can&apos;t remove an owner: another owner has to change their role first.
      </p>
      {query.isLoading ? (
        <Skeleton aria-busy className="mt-3 h-10 w-full" />
      ) : !query.data ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">Couldn&apos;t load the tokens.</p>
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          {tokens.length > 0 ? (
            <>
              <div className="mt-3">
                <Field label="Base URL">
                  <SecretField label="Base URL" value={scimBaseUrl(target.url, workspace.id)} />
                </Field>
              </div>
              <ul className="mt-3 divide-y divide-border/70 border-y border-border/70" aria-label="SCIM tokens">
                {tokens.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 py-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="truncate">{t.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {[t.lastUsedAt ? `Used ${formatLastUsed(t.lastUsedAt).toLowerCase()}` : "Never used", madeBy(t.createdBy, members)?.text].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={`Actions for ${t.label}`}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover touch:h-10 touch:w-10"
                      >
                        <Ellipsis className="h-4 w-4" aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem destructive onSelect={() => setRevoking(t)}>
                          Revoke
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                ))}
              </ul>
              {tokens.some((t) => madeBy(t.createdBy, members)?.left) ? (
                <p className="mt-2 text-sm text-muted-foreground">Someone who has left may still have a token, and could let themselves back in. Make a new one, then revoke theirs.</p>
              ) : null}
            </>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button variant="secondary" disabled={full} onClick={() => setCreating(true)}>
              New token
            </Button>
            {full ? <p className="text-sm text-muted-foreground">Revoke a token to make another.</p> : null}
          </div>
        </>
      )}
      <NewTokenDialog open={creating} onOpenChange={setCreating} />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke “${revoking?.label ?? ""}”?`}
        description="Your identity provider can't use it from now on. The people and groups it added stay. This can't be undone."
        confirmLabel="Revoke"
        onConfirm={revoke}
      />
    </section>
  );
}

function NewTokenDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { workspace } = useFrame();
  const { client, target } = useSession();
  const qc = useQueryClient();
  const id = React.useId();
  const [label, setLabel] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState<string | null>(null);

  // The secret lives in this dialog's state only, and goes when it closes.
  React.useEffect(() => {
    if (open) return;
    setLabel("");
    setError(null);
    setSecret(null);
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = label.trim();
    if (!name) {
      setError("Give the token a name");
      return;
    }
    setBusy(true);
    setError(null);
    const made = await wrap(() => client.scim.createToken(workspace.id, { label: name }));
    setBusy(false);
    // Somebody else may have made the last one there is room for: the list behind says so too.
    void qc.invalidateQueries({ queryKey: qk.scimTokens(workspace.id) });
    if (made.ok) setSecret(made.data.token.secret);
    else setError(made.error.code === "precondition_failed" ? `The workspace has ${SCIM_TOKENS_MAX} tokens, the most it can. Revoke one first.` : "Couldn't create the token. Try again.");
  };
  // The token shows once: a stray click outside or Escape must not lose it.
  const keep = (e: Event) => {
    if (secret) e.preventDefault();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next || !busy) && onOpenChange(next)}>
      <DialogContent className="w-[min(440px,calc(100vw-24px))]" aria-describedby={undefined} onEscapeKeyDown={keep} onInteractOutside={keep}>
        <DialogTitle className="text-base font-semibold">{secret ? "Copy your token" : "New SCIM token"}</DialogTitle>
        {secret ? (
          <div className="space-y-4 pt-1">
            <p className="text-sm text-muted-foreground">Enter both at your identity provider. You won&apos;t see the token again.</p>
            <Field label="Base URL">
              <SecretField label="Base URL" value={scimBaseUrl(target.url, workspace.id)} />
            </Field>
            <Field label="Token">
              <SecretField label="SCIM token" value={secret} />
            </Field>
            <div className="flex justify-end pt-1">
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4 pt-1">
            <Field label="Name" htmlFor={id}>
              <Input
                id={id}
                autoFocus
                maxLength={SCIM_LABEL_MAX}
                placeholder="Okta"
                value={label}
                aria-invalid={error && !label.trim() ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(e) => {
                  setLabel(e.target.value);
                  setError(null);
                }}
              />
            </Field>
            {error ? (
              <p id={`${id}-error`} role="alert" className="text-xs text-destructive-strong">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={busy}>
                Create token
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
