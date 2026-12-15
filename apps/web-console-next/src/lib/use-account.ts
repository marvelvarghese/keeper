"use client";

import * as React from "react";
import { wrap } from "@/lib/api";
import { useApiQuery, qk, type AsyncState } from "@/lib/query";
import { readStoredToken, useSession } from "@/lib/session";
import { appConfig } from "@/lib/app-config";
import { closeAllLocalDocs } from "@/lib/local-doc";
import { readOfflineAccount, wipeLocalData } from "@/lib/offline-cache";
import { resetOfflineRuntime } from "@/lib/offline-runtime";
import { haltLocalData } from "@/lib/local-registry";
import { resetAudioStores } from "@/lib/meetings/audio-store";
import { disposeAllOutboxes } from "@/lib/outbox-runtime";
import { wipeNativeAudio } from "@/lib/meetings/native-capture";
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
 * Log out: tell the API (best-effort), delete everything this device kept of
 * the person (every `keeper:<usr>:*` database: page documents, the outbox,
 * the offline set, unsynced changes, cached records, recorded audio waiting
 * to upload (KG-10); the offline code's `localStorage` keys; the service
 * worker's page cache — KN-2, KN-4; in the desktop app, the meeting audio
 * chunks on its disk — KG-11), forget
 * the token, go to sign in. A full navigation, so nothing of the session
 * survives in memory.
 */
export function useSignOut(): () => Promise<void> {
  const { client, setToken } = useSession();
  return React.useCallback(async () => {
    await wrap(() => client.auth.logout());
    const prefix = appConfig().storagePrefix;
    const storage = typeof window === "undefined" ? null : window.localStorage;
    const userId = readOfflineAccount(storage, prefix, readStoredToken());
    // Halt first: no runner may reopen (and so recreate) a database between
    // the wipe and the navigation to sign-in.
    haltLocalData();
    disposeAllOutboxes();
    await wipeLocalData(userId, storage, prefix, { closeOpen: closeAllLocalDocs });
    // The desktop app (KG-11): recorded chunks still on its disk go too.
    await wipeNativeAudio();
    resetOfflineRuntime();
    resetAudioStores();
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
