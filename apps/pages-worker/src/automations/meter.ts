// keeper-automation KU-4 review: a Worker invocation may make at most 1,000
// calls to D1, and one alarm runs many automations, each through the ordinary
// handlers. So the calls themselves are counted, whoever makes them, and the
// runner stops between two rows once enough are used; the next alarm goes on.

import type { Env } from "../env.js";

/** Stop starting work after this many calls to D1 and to other Workers. The most one more step takes (telling 50 people) still fits. */
export const CALLS_PER_ALARM = 550;

export interface Meter {
  /** The same bindings, counted. */
  env: Env;
  used(): number;
  /** Whether to leave what is left to the next alarm. */
  spent(): boolean;
}

const RAW = Symbol("the statement itself");
type Statement = D1PreparedStatement & { [RAW]?: D1PreparedStatement };

export function metered(env: Env, limit = CALLS_PER_ALARM): Meter {
  let calls = 0;
  const statement = (raw: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(raw, {
      get(target, key) {
        if (key === RAW) return target;
        const value = Reflect.get(target, key, target) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const out = (value as (...a: unknown[]) => unknown).apply(target, args);
          if (key === "bind") return statement(out as D1PreparedStatement);
          calls += 1;
          return out;
        };
      },
    });
  const service = (raw: Fetcher): Fetcher =>
    ({
      fetch: (input: RequestInfo, init?: RequestInit) => {
        calls += 1;
        return raw.fetch(input, init);
      },
    }) as unknown as Fetcher;

  const counted: Env = { ...env };
  const db = env.PLATFORM_DB;
  if (db) {
    counted.PLATFORM_DB = new Proxy(db, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => statement(target.prepare(sql));
        if (key === "batch") {
          return (statements: Statement[]) => {
            calls += 1;
            return target.batch(statements.map((s) => s[RAW] ?? s));
          };
        }
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  }
  for (const name of ["MEMBERSHIP_WORKER", "POLICY_WORKER", "IDENTITY_WORKER", "NOTIFICATIONS_WORKER", "INTEGRATIONS_WORKER"] as const) {
    if (env[name]) counted[name] = service(env[name]);
  }
  return { env: counted, used: () => calls, spent: () => calls >= limit };
}
