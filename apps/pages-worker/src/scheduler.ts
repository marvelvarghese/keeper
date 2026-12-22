// keeper-blocks KB-7: the workspace scheduler (design 2.7), pages-worker's
// first Durable Object class. One per workspace (`idFromName(orgId)`). It
// holds an alarm and nothing else of substance: the reminders are rows of
// kp_reminders in D1, and its storage keeps only which workspace it is (a
// Durable Object cannot read the name it was addressed by).
//
//   POST /schedule { orgId }  after a merge changed the workspace's reminders:
//                             set the alarm to the earliest scheduled one
//   alarm()                   send the due ones, then set the next alarm
//
// keeper-automation (KU) adds its run queue to the same object.

import type { Uuid } from "@saas/db/ids";
import { createSqlExecutor } from "@saas/db/d1";
import { createRemindersRepository } from "@saas/db/pages";
import type { Env } from "./env.js";
import { sendDueReminders } from "./reminders.js";

const ORG_KEY = "org";
/** An alarm set in the past fires at once; never sooner than this from now. */
const MIN_DELAY_MS = 1000;

/** The part of a Durable Object's state this class uses (typed structurally for tests). */
export interface SchedulerState {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    setAlarm(when: number | Date): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
}

/** The alarm time for the earliest due reminder, or null when none is scheduled. */
export function alarmFor(nextDue: string | null, now: number): number | null {
  if (!nextDue) return null;
  const at = Date.parse(nextDue);
  if (!Number.isFinite(at)) return null;
  return Math.max(at, now + MIN_DELAY_MS);
}

export class WorkspaceScheduler {
  constructor(
    private readonly state: SchedulerState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/schedule") return new Response("Not found", { status: 404 });
    let orgId: string | undefined;
    try {
      orgId = ((await request.json()) as { orgId?: unknown }).orgId as string | undefined;
    } catch {
      orgId = undefined;
    }
    if (typeof orgId !== "string" || !/^[0-9a-f-]{36}$/.test(orgId)) return new Response("Bad request", { status: 400 });
    await this.state.storage.put(ORG_KEY, orgId);
    await this.rearm(orgId as Uuid);
    return new Response(null, { status: 204 });
  }

  async alarm(): Promise<void> {
    const orgId = await this.state.storage.get<string>(ORG_KEY);
    if (!orgId) return;
    const summary = await sendDueReminders(this.env, orgId as Uuid, new Date());
    const at = alarmFor(summary.next, Date.now());
    if (at === null) await this.state.storage.deleteAlarm();
    else await this.state.storage.setAlarm(at);
  }

  private async rearm(orgId: Uuid): Promise<void> {
    if (!this.env.PLATFORM_DB) return;
    const executor = createSqlExecutor(this.env.PLATFORM_DB);
    try {
      const next = await createRemindersRepository(executor).nextDue(orgId);
      const at = alarmFor(next.ok ? next.value : null, Date.now());
      if (at === null) await this.state.storage.deleteAlarm();
      else await this.state.storage.setAlarm(at);
    } finally {
      await executor.dispose();
    }
  }
}

/** Tell the workspace's scheduler its reminders changed. Never throws. */
export async function wakeScheduler(env: Env, orgId: Uuid): Promise<void> {
  const ns = env.SCHEDULER;
  if (!ns) return;
  try {
    const stub = ns.get(ns.idFromName(orgId));
    await stub.fetch("https://scheduler.internal/schedule", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId }),
    });
  } catch {
    // The next merge wakes it again.
  }
}
