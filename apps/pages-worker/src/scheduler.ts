// keeper-blocks KB-7: the workspace scheduler (design 2.7), pages-worker's
// first Durable Object class. One per workspace (`idFromName(orgId)`). It
// holds an alarm and nothing else of substance: the reminders are rows of
// kp_reminders in D1, and its storage keeps only which workspace it is (a
// Durable Object cannot read the name it was addressed by).
//
//   POST /schedule { orgId }  after its reminders or its run queue changed: set
//                             the alarm to whatever is due first
//   alarm()                   send the due ones, then set the next alarm
//
// keeper-automation KU-4 adds its run queue to the same object: rows of
// kp_automation_runs, run as they come due after the reminders. KU-7 adds the
// pull requests rows point at (kp_github_links), asked about when due, before
// the runs they may set off. keeper-followup KX-6 adds the meeting notes to be
// posted to Slack (kx_note_posts).

import type { Uuid } from "@saas/db/ids";
import { createSqlExecutor } from "@saas/db/d1";
import { createAutomationsRepository, createGithubLinksRepository, createNotePostsRepository, refreshGithubLinks, workspacesWithOverdueRuns } from "@saas/db/databases";
import { createRemindersRepository } from "@saas/db/pages";
import type { Env } from "./env.js";
import { metered } from "./automations/meter.js";
import { runDueAutomations } from "./automations/run.js";
import { checkDueLinks } from "./github/links.js";
import { sendDueReminders } from "./reminders.js";
import { runDueNotePosts } from "./slack/notes.js";

const ORG_KEY = "org";
/** An alarm set in the past fires at once; never sooner than this from now. */
const MIN_DELAY_MS = 1000;
/** After an alarm that failed. */
const FAILED_DELAY_MS = 60_000;

/** The part of a Durable Object's state this class uses (typed structurally for tests). */
export interface SchedulerState {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    setAlarm(when: number | Date): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
}

/** The alarm time for the earliest due reminder or run, or null when there is none. */
export function alarmFor(nextDue: string | null, now: number, minDelay = MIN_DELAY_MS): number | null {
  if (!nextDue) return null;
  const at = Date.parse(nextDue);
  if (!Number.isFinite(at)) return null;
  return Math.max(at, now + minDelay);
}

export class WorkspaceScheduler {
  constructor(
    private readonly state: SchedulerState,
    private readonly env: Env,
  ) {}

  /** Counts wakes, so one that comes while an alarm is being set is not lost to an older answer. */
  private wakes = 0;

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
    try {
      await this.rearm(orgId as Uuid);
    } catch (err) {
      // What is due could not be read. An earlier wake may have left it to this one, so look again in a minute.
      console.warn(JSON.stringify({ msg: "scheduler wake failed", error: err instanceof Error ? err.message : String(err) }));
      await this.state.storage.setAlarm(Date.now() + FAILED_DELAY_MS);
    }
    return new Response(null, { status: 204 });
  }

  async alarm(): Promise<void> {
    const orgId = await this.state.storage.get<string>(ORG_KEY);
    if (!orgId) return;
    // One kind of work failing must not keep the other from its turn, and a
    // failure waits a minute: what was due still is, and is tried again then.
    let failed = false;
    // All draw on what one invocation may call.
    const meter = metered(this.env);
    const work = {
      reminders: () => sendDueReminders(meter.env, orgId as Uuid, new Date(), meter),
      automations: () => runDueAutomations(meter.env, orgId as Uuid, new Date(), meter),
      notePosts: () => runDueNotePosts(meter.env, orgId as Uuid, new Date(), meter),
      // Last: it waits for GitHub, and nothing should wait for it. What it sets off is run at once by the next alarm.
      github: () => checkDueLinks(meter.env, orgId as Uuid, new Date(), meter),
    };
    for (const [name, run] of Object.entries(work)) {
      try {
        await run();
      } catch (err) {
        failed = true;
        console.warn(JSON.stringify({ msg: "scheduler alarm failed", work: name, error: err instanceof Error ? err.message : String(err) }));
      }
    }
    // This throwing is the platform's to retry.
    await this.rearm(orgId as Uuid, failed ? FAILED_DELAY_MS : MIN_DELAY_MS);
  }

  /** Sets the alarm for whatever is due first. */
  private async rearm(orgId: Uuid, minDelay = MIN_DELAY_MS): Promise<void> {
    if (!this.env.PLATFORM_DB) return;
    const executor = createSqlExecutor(this.env.PLATFORM_DB);
    const wake = ++this.wakes;
    try {
      const reminder = await createRemindersRepository(executor).nextDue(orgId);
      if (!reminder.ok) throw new Error("the next reminder could not be read");
      const run = await createAutomationsRepository(executor).nextDue(orgId);
      const post = await createNotePostsRepository(executor).nextDue(orgId);
      const link = this.env.INTEGRATIONS_WORKER ? await createGithubLinksRepository(executor).nextDue(orgId) : null;
      // A wake since then reads what this one may have missed, and sets the alarm itself.
      if (wake !== this.wakes) return;
      const times = [reminder.value, run, post, link].map((due) => alarmFor(due, Date.now(), minDelay)).filter((t): t is number => t !== null);
      if (times.length === 0) await this.state.storage.deleteAlarm();
      else await this.state.storage.setAlarm(Math.min(...times));
    } finally {
      await executor.dispose();
    }
  }
}

/** A run this long overdue has lost its wake. */
const OVERDUE_MS = 60 * 60_000;

/** The daily net under the wakes: workspaces whose runs are overdue are woken again. Returns how many. */
export async function wakeOverdue(env: Env, now: Date): Promise<number> {
  if (!env.PLATFORM_DB) return 0;
  const orgs = await workspacesWithOverdueRuns(createSqlExecutor(env.PLATFORM_DB), new Date(now.getTime() - OVERDUE_MS).toISOString(), 200);
  for (const orgId of orgs) await wakeScheduler(env, orgId as Uuid);
  return orgs.length;
}

/** A pull request still open is asked about at least this often: a little under the daily cron's round. */
const GITHUB_STALE_MS = 20 * 60 * 60_000;
/** One GitHub said nothing of, weekly: connecting GitHub or adding a repository asks about them at once. */
const GITHUB_HIDDEN_MS = 7 * 24 * 60 * 60_000;

/** KU-7: the daily look at open pull requests, in case GitHub's word of a change was lost. Returns how many workspaces have some. */
export async function wakeGithub(env: Env, now: Date): Promise<number> {
  if (!env.PLATFORM_DB || !env.INTEGRATIONS_WORKER) return 0;
  const orgs = await refreshGithubLinks(
    createSqlExecutor(env.PLATFORM_DB),
    now.toISOString(),
    new Date(now.getTime() - GITHUB_STALE_MS).toISOString(),
    new Date(now.getTime() - GITHUB_HIDDEN_MS).toISOString(),
    5000,
    200,
  );
  for (const orgId of orgs) await wakeScheduler(env, orgId as Uuid);
  return orgs.length;
}

/** Tell the workspace's scheduler its reminders, its run queue or its pull requests changed. Never throws. */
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
    // The next change wakes it again.
  }
}
