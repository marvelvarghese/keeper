// The ImportJob Durable Object (KR-4, design §3): one per import, named by the
// job's id. It holds nothing but the id; the job's state is in D1. Its alarm
// runs one step and sets the next, so an import runs whether or not anyone
// has the page open, and a deploy or an eviction mid-way only delays the next
// alarm: the step it runs reads where the last one stopped.

import type { Uuid } from "@saas/db/ids";
import type { Env } from "../env.js";
import { runImportStep } from "./runner.js";

/** Pause between steps, so other work on the database gets its turn. */
const STEP_GAP_MS = 250;

export class ImportJob implements DurableObject {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  /** `POST /start` `{ jobId }`: remember the job and run its first step now. */
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const body = (await request.json().catch(() => null)) as { jobId?: unknown } | null;
    if (!body || typeof body.jobId !== "string") return new Response(null, { status: 400 });
    await this.state.storage.put("jobId", body.jobId);
    await this.state.storage.setAlarm(Date.now());
    return new Response(null, { status: 204 });
  }

  async alarm(): Promise<void> {
    const jobId = await this.state.storage.get<string>("jobId");
    if (!jobId) return;
    const result = await runImportStep(this.env, jobId as Uuid);
    if (result === "more") {
      await this.state.storage.setAlarm(Date.now() + STEP_GAP_MS);
    } else {
      await this.state.storage.deleteAll();
    }
  }
}

/** Wake the job's object. Best effort: without the binding (tests) the job waits for its steps to be run. */
export async function startImportJob(env: Env, jobId: Uuid): Promise<void> {
  if (!env.IMPORT_JOBS) return;
  const stub = env.IMPORT_JOBS.get(env.IMPORT_JOBS.idFromName(jobId));
  await stub.fetch("https://import-job/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId }),
  });
}
