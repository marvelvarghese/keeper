"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import type { AgentConnectionAccess } from "@saas/contracts/pages";
import { CenteredScreen, FieldError } from "@/components/auth/centered";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { appName } from "@/lib/app-config";
import { loginPathFor } from "@/lib/redirect";
import { readStoredToken, useSession } from "@/lib/session";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function isSafeClientRedirect(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * OAuth 2.1 agent consent screen (`/connect?request=…`).
 *
 * Shown outside any workspace in the same 320px centred column as `/login`:
 * mark, "<Client> wants to use your Keeper", redirect host in faint text,
 * workspace select, Read / Read and edit radio rows, optional "Limit to one
 * page" picker, primary "Allow", and quiet "Cancel".
 */
export function ConnectScreen() {
  const router = useRouter();
  const requestId = useSearchParams().get("request")?.trim() ?? "";
  const { client } = useSession();

  const [authChecked, setAuthChecked] = React.useState(false);
  const [hasToken, setHasToken] = React.useState(false);

  React.useEffect(() => {
    const token = readStoredToken();
    if (!token) {
      const target = requestId
        ? `/connect?request=${encodeURIComponent(requestId)}`
        : "/connect";
      router.replace(loginPathFor(target));
      return;
    }
    setHasToken(true);
    setAuthChecked(true);
  }, [requestId, router]);

  const previewQuery = useQuery({
    queryKey: ["agentConnect", requestId],
    queryFn: () => client.agentConnect.get(requestId),
    enabled: authChecked && hasToken && requestId.length > 0,
    retry: false,
  });

  const orgsQuery = useQuery({
    queryKey: ["agentConnectOrgs"],
    queryFn: async () => (await client.organizations.list()).organizations,
    enabled: authChecked && hasToken && Boolean(previewQuery.data),
    retry: false,
  });

  const [selectedOrgId, setSelectedOrgId] = React.useState("");
  const [access, setAccess] = React.useState<AgentConnectionAccess>("read");
  const [limitToOnePage, setLimitToOnePage] = React.useState(false);
  const [rootPageId, setRootPageId] = React.useState("");
  const [submitting, setSubmitting] = React.useState<"approve" | "deny" | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // Default to the first workspace once loaded. Access intentionally defaults
  // to "read" so untrusted clients cannot pre-select write access.
  React.useEffect(() => {
    if (!selectedOrgId && orgsQuery.data && orgsQuery.data.length > 0) {
      setSelectedOrgId(orgsQuery.data[0]!.id);
    }
  }, [orgsQuery.data, selectedOrgId]);

  const pagesQuery = useQuery({
    queryKey: ["agentConnectPages", selectedOrgId],
    queryFn: async () => (await client.pages.list(selectedOrgId)).pages,
    enabled: authChecked && hasToken && Boolean(selectedOrgId) && limitToOnePage,
    retry: false,
  });

  // Reset chosen page when switching workspaces.
  React.useEffect(() => {
    setRootPageId("");
  }, [selectedOrgId]);

  // Redirect to login if the session expired (401).
  React.useEffect(() => {
    const err = (previewQuery.error ?? orgsQuery.error) as { status?: number } | null;
    if (err?.status === 401) {
      const target = requestId
        ? `/connect?request=${encodeURIComponent(requestId)}`
        : "/connect";
      router.replace(loginPathFor(target));
    }
  }, [previewQuery.error, orgsQuery.error, requestId, router]);

  const handleAllow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrgId) {
      setError("Choose a workspace.");
      return;
    }
    if (limitToOnePage && !rootPageId) {
      setError("Choose a page to limit access to.");
      return;
    }
    setError(null);
    setSubmitting("approve");
    try {
      const res = await client.agentConnect.approve(requestId, {
        orgId: selectedOrgId,
        access,
        rootPageId: limitToOnePage ? rootPageId : null,
      });
      if (!isSafeClientRedirect(res.redirectTo)) {
        setError("Invalid client redirect URL.");
        setSubmitting(null);
        return;
      }
      window.location.assign(res.redirectTo);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not complete authorization. The request may have expired.",
      );
      setSubmitting(null);
    }
  };

  const handleCancel = async () => {
    setError(null);
    setSubmitting("deny");
    try {
      const res = await client.agentConnect.deny(requestId);
      if (isSafeClientRedirect(res.redirectTo)) {
        window.location.assign(res.redirectTo);
        return;
      }
      router.replace("/");
    } catch {
      router.replace("/");
    }
  };

  if (!authChecked || !hasToken) {
    return (
      <CenteredScreen heading={`Connect to ${appName()}`}>
        <div aria-busy className="space-y-3">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </CenteredScreen>
    );
  }

  if (!requestId || previewQuery.isError) {
    return (
      <CenteredScreen heading="Authorization link expired">
        <p className="text-center text-sm text-muted-foreground">
          This connection request is missing, expired, or has already been used.
          Start again from your MCP client.
        </p>
      </CenteredScreen>
    );
  }

  if (previewQuery.isPending || orgsQuery.isPending) {
    return (
      <CenteredScreen heading={`Connect to ${appName()}`}>
        <div aria-busy className="space-y-3">
          <Skeleton className="h-5 w-48 mx-auto" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </CenteredScreen>
    );
  }

  const preview = previewQuery.data;
  const orgs = orgsQuery.data ?? [];
  const pages = pagesQuery.data ?? [];

  return (
    <CenteredScreen heading={`${preview.clientName} wants to use your ${appName()}`}>
      <p className="-mt-4 mb-5 text-center text-xs text-muted-foreground">
        Redirects to {preview.redirectHost}
      </p>

      {orgs.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">
          You don&apos;t belong to any workspace yet. Create a workspace first, then
          reconnect.
        </p>
      ) : (
        <form onSubmit={handleAllow} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="connect-workspace">Workspace</Label>
            <select
              id="connect-workspace"
              value={selectedOrgId}
              onChange={(e) => setSelectedOrgId(e.target.value)}
              disabled={submitting !== null}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {orgs.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
          </div>

          <fieldset className="space-y-2" disabled={submitting !== null}>
            <legend className="text-sm font-medium leading-none">Access</legend>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-input px-3 py-2 text-sm hover:bg-accent/50">
              <input
                type="radio"
                name="connect-access"
                value="read"
                checked={access === "read"}
                onChange={() => setAccess("read")}
              />
              <span>Read pages</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-input px-3 py-2 text-sm hover:bg-accent/50">
              <input
                type="radio"
                name="connect-access"
                value="write"
                checked={access === "write"}
                onChange={() => setAccess("write")}
              />
              <span>Read and edit pages</span>
            </label>
          </fieldset>

          <div className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={limitToOnePage}
                onChange={(e) => setLimitToOnePage(e.target.checked)}
                disabled={submitting !== null}
              />
              <span>Limit to one page</span>
            </label>

            {limitToOnePage && (
              <select
                aria-label="Limit to page"
                value={rootPageId}
                onChange={(e) => setRootPageId(e.target.value)}
                disabled={submitting !== null || pagesQuery.isPending}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">
                  {pagesQuery.isPending ? "Loading pages…" : "Select a page…"}
                </option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.icon ? `${p.icon} ` : ""}
                    {p.title || "Untitled"}
                  </option>
                ))}
              </select>
            )}
          </div>

          {error && <FieldError id="connect-error">{error}</FieldError>}

          <div className="flex flex-col gap-2 pt-1">
            <Button type="submit" disabled={submitting !== null} className="w-full">
              {submitting === "approve" ? "Allowing…" : "Allow"}
            </Button>
            <Button
              type="button"
              variant="quiet"
              disabled={submitting !== null}
              onClick={handleCancel}
              className="w-full"
            >
              {submitting === "deny" ? "Cancelling…" : "Cancel"}
            </Button>
          </div>
        </form>
      )}
    </CenteredScreen>
  );
}
