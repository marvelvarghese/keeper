"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, FileText, Plus } from "lucide-react";
import type { PublicAgentConnection, PublicMember, PublicPage } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { cachedTreePages } from "@/components/pages/use-pages";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import {
  agentAccessLabel,
  canCreateWriteAgent,
  canManageAllAgents,
  formatLastUsed,
  mcpEndpointUrl,
} from "@/lib/agents";
import { pageTitle } from "@/lib/page-tree";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

export function AgentsSection() {
  const { workspace } = useFrame();
  const { client, target } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const showMembers = canManageAllAgents(workspace.role);
  const canWrite = canCreateWriteAgent(workspace.role);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [revokeTarget, setRevokeTarget] = React.useState<PublicAgentConnection | null>(null);

  const connectionsQuery = useQuery<PublicAgentConnection[]>({
    queryKey: qk.agents(orgId),
    queryFn: async () => (await client.agents.list(orgId)).connections,
  });

  const membersQuery = useQuery<PublicMember[]>({
    queryKey: qk.members(orgId),
    queryFn: async () => (await client.memberships.listMembers(orgId)).members,
    enabled: showMembers,
  });

  // Every page at the top, meetings too (KG-33): one can be an agent's root.
  const topPages = useQuery({
    queryKey: [...qk.pages(orgId), "top-with-meetings"],
    queryFn: async () => (await client.pages.list(orgId, { parent: null, teamspace: null, limit: 100 })).pages,
  });
  const knownPages = React.useMemo(() => {
    const byId = new Map<string, PublicPage>();
    for (const p of topPages.data ?? []) byId.set(p.id, p);
    for (const p of cachedTreePages(qc, orgId)) byId.set(p.id, p);
    return [...byId.values()];
  }, [orgId, qc, topPages.data]);

  const pageById = React.useMemo(() => {
    const map = new Map<string, PublicPage>();
    for (const p of knownPages) map.set(p.id, p);
    return map;
  }, [knownPages]);

  const memberNameById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const m of membersQuery.data ?? []) {
      map.set(m.subjectId, m.displayName?.trim() || m.email || m.subjectId);
    }
    return map;
  }, [membersQuery.data]);

  const connections = connectionsQuery.data ?? [];
  const mcpUrl = mcpEndpointUrl(target.url);

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    try {
      await client.agents.revoke(orgId, revokeTarget.id);
      await qc.invalidateQueries({ queryKey: qk.agents(orgId) });
      toast("Agent connection revoked");
    } catch {
      toast("Couldn't revoke that connection");
    } finally {
      setRevokeTarget(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Connect AI agents to this workspace over MCP with scoped read or edit access.
        </p>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          New token
        </Button>
      </div>

      {connectionsQuery.isLoading ? (
        <div className="space-y-2.5 pt-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : connectionsQuery.error ? (
        <p className="text-sm text-faint">Couldn&apos;t load agent connections.</p>
      ) : connections.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/70 px-4 py-4">
          <span className="text-sm text-faint">No agents connected</span>
          <Button size="sm" variant="secondary" onClick={() => setCreateOpen(true)}>
            New token
          </Button>
        </div>
      ) : (
        <ul className="divide-y divide-border/70 border-y border-border/70" aria-label="Agent connections">
          {connections.map((conn) => {
            const rootPage = conn.rootPageId ? pageById.get(conn.rootPageId) : null;
            const ownerName = showMembers ? memberNameById.get(conn.userId) : undefined;
            return (
              <li
                key={conn.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="truncate font-medium text-foreground">{conn.name}</span>
                    {conn.tokenPrefix ? (
                      <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                        {conn.tokenPrefix}…
                      </code>
                    ) : null}
                    {ownerName ? <span className="truncate text-xs text-faint">{ownerName}</span> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span>{agentAccessLabel(conn.access)}</span>
                    <span aria-hidden>·</span>
                    <span className="inline-flex min-w-0 items-center gap-1">
                      {conn.rootPageId ? (
                        <>
                          {rootPage?.icon ? (
                            <span aria-hidden>{rootPage.icon}</span>
                          ) : (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
                          )}
                          <span className="truncate">{rootPage ? pageTitle(rootPage) : "One page"}</span>
                        </>
                      ) : (
                        "All pages"
                      )}
                    </span>
                    <span aria-hidden>·</span>
                    <span className="text-faint">{formatLastUsed(conn.lastUsedAt)}</span>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="quiet"
                  className="shrink-0 text-muted-foreground hover:text-destructive-strong"
                  onClick={() => setRevokeTarget(conn)}
                >
                  Revoke
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <NewTokenDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        orgId={orgId}
        canWrite={canWrite}
        pages={knownPages}
        mcpUrl={mcpUrl}
        onCreated={() => void qc.invalidateQueries({ queryKey: qk.agents(orgId) })}
      />

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(o) => !o && setRevokeTarget(null)}
        title={`Revoke “${revokeTarget?.name ?? ""}”?`}
        description="Any agent using this connection will lose access on its next request."
        confirmLabel="Revoke"
        onConfirm={handleRevoke}
      />
    </div>
  );
}

function NewTokenDialog({
  open,
  onOpenChange,
  orgId,
  canWrite,
  pages,
  mcpUrl,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  canWrite: boolean;
  pages: PublicPage[];
  mcpUrl: string;
  onCreated: () => void;
}) {
  const { client } = useSession();
  const { toast } = useToast();
  const [name, setName] = React.useState("");
  const [access, setAccess] = React.useState<"read" | "write">(canWrite ? "write" : "read");
  const [scope, setScope] = React.useState<"workspace" | "page">("workspace");
  const [rootPageId, setRootPageId] = React.useState<string>("");
  const [submitting, setSubmitting] = React.useState(false);
  const [createdToken, setCreatedToken] = React.useState<string | null>(null);
  const [copiedField, setCopiedField] = React.useState<"token" | "url" | null>(null);

  React.useEffect(() => {
    if (!open) {
      setName("");
      setAccess(canWrite ? "write" : "read");
      setScope("workspace");
      setRootPageId("");
      setCreatedToken(null);
      setCopiedField(null);
    }
  }, [open, canWrite]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      toast("Enter a name for this token");
      return;
    }
    if (scope === "page" && !rootPageId) {
      toast("Pick a page to limit this token to");
      return;
    }
    setSubmitting(true);
    try {
      const res = await client.agents.create(orgId, {
        name: trimmed,
        access: canWrite ? access : "read",
        rootPageId: scope === "page" ? rootPageId : null,
      });
      setCreatedToken(res.token ?? null);
      onCreated();
    } catch {
      toast("Couldn't create token");
    } finally {
      setSubmitting(false);
    }
  };

  const copyValue = async (value: string, field: "token" | "url") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      toast(field === "token" ? "Token copied" : "MCP URL copied");
    } catch {
      toast("Couldn't copy to clipboard");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(440px,calc(100vw-24px))]" aria-describedby={undefined}>
        <DialogTitle className="text-base font-semibold">
          {createdToken ? "Agent token created" : "New agent token"}
        </DialogTitle>

        {createdToken ? (
          <div className="space-y-4 pt-1">
            <p className="text-sm text-muted-foreground">
              Copy this token now. <span className="font-medium text-foreground">You won&apos;t see this again.</span>
            </p>
            <div className="space-y-1.5">
              <label htmlFor="agent-created-token" className="text-xs font-medium text-muted-foreground">
                Bearer token
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="agent-created-token"
                  readOnly
                  value={createdToken}
                  className="font-mono text-xs"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() => void copyValue(createdToken, "token")}
                >
                  {copiedField === "token" ? (
                    <Check className="mr-1 h-3.5 w-3.5" aria-hidden />
                  ) : (
                    <Copy className="mr-1 h-3.5 w-3.5" aria-hidden />
                  )}
                  Copy
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="agent-mcp-url" className="text-xs font-medium text-muted-foreground">
                MCP endpoint URL
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="agent-mcp-url"
                  readOnly
                  value={mcpUrl}
                  className="font-mono text-xs"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() => void copyValue(mcpUrl, "url")}
                >
                  {copiedField === "url" ? (
                    <Check className="mr-1 h-3.5 w-3.5" aria-hidden />
                  ) : (
                    <Copy className="mr-1 h-3.5 w-3.5" aria-hidden />
                  )}
                  Copy
                </Button>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 pt-1">
            <div className="space-y-1.5">
              <label htmlFor="agent-token-name" className="text-xs font-medium text-muted-foreground">
                Name
              </label>
              <Input
                id="agent-token-name"
                autoFocus
                maxLength={80}
                placeholder="Claude Code"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">Access</legend>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-selected">
                  <input
                    type="radio"
                    name="agent-access"
                    value="read"
                    checked={access === "read"}
                    onChange={() => setAccess("read")}
                  />
                  <span>Read</span>
                </label>
                <label
                  className={`flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-selected ${
                    canWrite ? "cursor-pointer" : "cursor-not-allowed opacity-50"
                  }`}
                >
                  <input
                    type="radio"
                    name="agent-access"
                    value="write"
                    disabled={!canWrite}
                    checked={access === "write"}
                    onChange={() => setAccess("write")}
                  />
                  <span>Can edit</span>
                </label>
              </div>
              {!canWrite ? (
                <p className="text-xs text-faint">Viewers can create read-only tokens.</p>
              ) : null}
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">Scope</legend>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-selected">
                  <input
                    type="radio"
                    name="agent-scope"
                    value="workspace"
                    checked={scope === "workspace"}
                    onChange={() => setScope("workspace")}
                  />
                  <span>Whole workspace</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-selected">
                  <input
                    type="radio"
                    name="agent-scope"
                    value="page"
                    checked={scope === "page"}
                    onChange={() => {
                      setScope("page");
                      if (!rootPageId && pages[0]) setRootPageId(pages[0].id);
                    }}
                  />
                  <span>One page</span>
                </label>
              </div>

              {scope === "page" ? (
                <select
                  aria-label="Limit to page"
                  value={rootPageId}
                  onChange={(e) => setRootPageId(e.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground focus:border-primary focus:outline-none"
                >
                  {pages.length === 0 ? (
                    <option value="">No pages in workspace</option>
                  ) : (
                    pages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.icon ? `${p.icon} ` : ""}
                        {pageTitle(p)}
                      </option>
                    ))
                  )}
                </select>
              ) : null}
            </fieldset>

            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "Creating…" : "Create token"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
