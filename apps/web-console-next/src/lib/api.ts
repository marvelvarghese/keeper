// App-side glue for `@saas/sdk`.
//
// All wire I/O goes through the typed `Keeper` resource clients in
// `@saas/sdk`. This file keeps only what is the app's own concern:
//
//   - `ApiTarget` / `apiTargets` / `deployEnv` / `isLocked` — which API this
//     build talks to. A deploy is locked to its own environment; an unlocked
//     build (local `next dev`) defaults to stage. The SDK deliberately doesn't
//     carry "which environment am I pointed at".
//   - `createClient` — constructs a `Keeper` against a target, wired to a
//     bearer token (or none).
//   - `ApiResult<T>` / `ApiErrorBody` / `wrap` — the result envelope the query
//     hook and the screens consume. `wrap` adapts a `Promise<T>` + thrown
//     `KeeperError` into it. NO route strings, NO header building, NO JSON
//     decoding happens here — that all comes from the SDK.

import { Keeper, KeeperError, type ClientOptions } from "@saas/sdk";
import { DEPLOY_ENVIRONMENTS, apiEdgeWorkersDevUrl, appConfig, type AppConfig } from "./app-config";

export interface ApiTarget {
  name: string;
  url: string;
}

declare const process: { env: Record<string, string | undefined> } | undefined;

const LOCAL_API_URL: string | undefined =
  typeof process !== "undefined" ? process.env.NEXT_PUBLIC_LOCAL_API_URL || undefined : undefined;

/** Every API target this console can talk to, under the config in force. */
export function allTargets(config: AppConfig = appConfig()): ApiTarget[] {
  const deployed = DEPLOY_ENVIRONMENTS.map((name) => ({ name, url: apiEdgeWorkersDevUrl(name, config) }));
  if (LOCAL_API_URL && !config.deployEnv) {
    return [{ name: "local", url: LOCAL_API_URL }, ...deployed];
  }
  return deployed;
}

/** The single environment this deploy serves, when it is locked to one. */
export function deployEnv(config: AppConfig = appConfig()): string | undefined {
  return config.deployEnv;
}

/** The targets the user may pick: only the deploy's own when it is locked. */
export function apiTargets(config: AppConfig = appConfig()): ApiTarget[] {
  const env = deployEnv(config);
  const all = allTargets(config);
  return env ? all.filter((t) => t.name === env) : all;
}

/** True when this deploy serves exactly one environment (no target switcher). */
export function isLocked(config: AppConfig = appConfig()): boolean {
  return apiTargets(config).length === 1 && !!deployEnv(config);
}

export interface ApiErrorBody {
  code: string;
  message: string;
  reason?: string | undefined;
  details?: Record<string, unknown> | undefined;
  requestId?: string | undefined;
}

export type ApiResult<T> =
  | { ok: true; data: T; meta: { requestId: string; cursor: string | null } }
  | { ok: false; error: ApiErrorBody; status: number };

export function createClient(target: ApiTarget, token: string | null): Keeper {
  const opts: ClientOptions = { baseUrl: target.url };
  if (token) opts.auth = { kind: "bearer", token };
  return new Keeper(opts);
}

/**
 * Adapt an SDK promise into the `ApiResult<T>` envelope. Typed
 * `KeeperError` subclasses surface as `{ ok: false }` carrying the
 * envelope's `code`/`message`/`reason`/`details`/`requestId`. Network errors
 * collapse to `code: "network_error"`.
 */
export async function wrap<T>(fn: () => Promise<T>): Promise<ApiResult<T>> {
  try {
    const data = await fn();
    return { ok: true, data, meta: { requestId: "", cursor: null } };
  } catch (e) {
    if (e instanceof KeeperError) {
      const body: ApiErrorBody = {
        code: e.code,
        message: e.message,
        details: e.details,
        requestId: e.requestId,
      };
      const reason = e.details["reason"];
      if (typeof reason === "string") body.reason = reason;
      return { ok: false, status: e.status, error: body };
    }
    return {
      ok: false,
      status: 0,
      error: {
        code: "network_error",
        message: (e as Error).message ?? "network unreachable",
      },
    };
  }
}
