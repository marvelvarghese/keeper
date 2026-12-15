"use client";

import * as React from "react";
import { wrap } from "@/lib/api";
import { useApiQuery, qk, type AsyncState } from "@/lib/query";
import { readStoredToken, useSession } from "@/lib/session";
import { appConfig } from "@/lib/app-config";
import { readOfflineAccount, wipeLocalData } from "@/lib/offline-cache";
import { LOGIN_PATH } from "@/lib/routes";
import { beginSignOut } from "@/lib/use-require-auth";
import type { AuthUser } from "@saas/contracts/auth";
import type { PublicOrganization } from "@saas/contracts/membership";

/** The signed-in person's workspaces: one shared, cached query. */
export function useWorkspaces(enabled = true): AsyncState<PublicOrganization[]> {
  const { client } = useSession();
  return useApiQuery(
    qk.workspaces(),
    () => wrap(async () => (await client.organizations.list()).organizations),
    { enabled },
  );
}

/** The signed-in person. */
export function useProfile(enabled = true): AsyncState<AuthUser> {
  const { client } = useSession();
  return useApiQuery(qk.profile(), () => wrap(async () => (await client.auth.getProfile()).user), {
    enabled,
  });
}

/**
 * Log out: tell the API (best-effort), delete what this device kept of the
 * person (their page documents and cached records, KN-2), forget the token,
 * go to sign in. A full navigation, so nothing of the session survives in
 * memory.
 */
export function useSignOut(): () => Promise<void> {
  const { client, setToken } = useSession();
  return React.useCallback(async () => {
    await wrap(() => client.auth.logout());
    const prefix = appConfig().storagePrefix;
    const storage = typeof window === "undefined" ? null : window.localStorage;
    await wipeLocalData(readOfflineAccount(storage, prefix, readStoredToken()), storage, prefix);
    beginSignOut();
    setToken(null);
    window.location.assign(LOGIN_PATH);
  }, [client, setToken]);
}

/**
 * A token the API no longer accepts is the same as none: drop it, and the
 * auth guard sends the person to sign in and back.
 */
export function useDropExpiredSession(...errors: Array<{ code: string } | null>): void {
  const { setToken } = useSession();
  const expired = errors.some((e) => e?.code === "unauthenticated");
  React.useEffect(() => {
    if (expired) setToken(null);
  }, [expired, setToken]);
}
