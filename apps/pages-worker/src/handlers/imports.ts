// KR-4: starting and following an import.
//
//   POST /v1/organizations/{org}/imports?source=markdown&parentId=pg_…
//        the zip as the raw body (Content-Length, x-file-name); 202 + the job
//   GET  /v1/organizations/{org}/imports            the caller's recent jobs
//   GET  /v1/organizations/{org}/imports/{id}       one of them
//   POST /v1/organizations/{org}/imports/{id}/cancel
//
// Imports are a person's: an agent connection or a service principal cannot
// start or see one (a file upload is not something MCP clients do well,
// design §7), and a member sees only the jobs they started.

import {
  IMPORT_ACTIVE_MAX,
  IMPORT_ACTIVE_PER_PERSON_MAX,
  IMPORT_ERROR_CODES,
  IMPORT_SOURCES,
  IMPORT_ZIP_MAX_BYTES,
  type ImportSource,
} from "@saas/contracts/imports";
import { PAGE_ERROR_CODES } from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { effectiveActorId } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parsePagePublicId } from "../ids.js";
import { startImportJob } from "../imports/durable.js";
import { appendImportEvent } from "../imports/runner.js";
import { createImportStore, toPublicImportJob } from "../imports/store.js";
import { pageInTrash, pageNotFound, resolveFileStore, unavailable, withDatabase, type RouteContext } from "./shared.js";

const FILE_NAME_MAX = 255;
const LIST_LIMIT = 20;

function isPerson(ctx: RouteContext): boolean {
  return ctx.actor.subjectType === "user" && !ctx.actor.agent;
}

function parseZipName(raw: string | null): string | null {
  if (raw === null || raw.trim() === "") return "import.zip";
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const cleaned = decoded.replace(/[\x00-\x1f\x7f]/g, "").replace(/[/\\]/g, "_").trim();
  if (cleaned.length > FILE_NAME_MAX) return null;
  return cleaned || "import.zip";
}

class TooLarge extends Error {}

export async function handleCreateImport(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  if (!isPerson(ctx)) return denied(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const files = resolveFileStore(ctx.env);
  if (!files) return unavailable(requestId);

  const url = new URL(ctx.request.url);
  const fields: Record<string, string[]> = {};
  const source = url.searchParams.get("source") ?? "markdown";
  if (!(IMPORT_SOURCES as readonly string[]).includes(source)) fields.source = ["Must be markdown or notion"];
  const rawParent = url.searchParams.get("parentId");
  const parentId = rawParent === null || rawParent === "" ? null : parsePagePublicId(rawParent);
  if (rawParent && !parentId) fields.parentId = ["Must be a page id"];
  const fileName = parseZipName(ctx.request.headers.get("x-file-name"));
  if (fileName === null) fields["x-file-name"] = [`Must be a URI-encoded file name of at most ${FILE_NAME_MAX} characters`];
  const lengthHeader = ctx.request.headers.get("content-length");
  const declared = lengthHeader !== null && /^\d+$/.test(lengthHeader.trim()) ? Number(lengthHeader.trim()) : null;
  if (declared === null) fields["content-length"] = ["Content-Length header is required"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  if (declared! > IMPORT_ZIP_MAX_BYTES) {
    return errorResponse(PAGE_ERROR_CODES.FILE_TOO_LARGE, `A zip can be at most ${IMPORT_ZIP_MAX_BYTES} bytes`, 413, requestId, {
      maxBytes: IMPORT_ZIP_MAX_BYTES,
    });
  }
  if (!ctx.request.body || declared === 0) return validationError(requestId, { body: ["The zip is empty"] });

  if (!(await isAllowed(bindings, actor, orgId, "page.create", requestId, parentId ?? undefined))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (parentId) {
      const parent = await repo.getPage(orgId, parentId);
      if (!parent.ok) return parent.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
      if (parent.value.trashedAt) return pageInTrash(requestId, "The parent page is in the trash");
    }
    const store = createImportStore(executor);
    const jobId = crypto.randomUUID() as Uuid;
    const zipKey = `imports/${orgId}/${jobId}.zip`;
    // The job is reserved before the body is read, in one statement that
    // counts the active ones, so concurrent uploads cannot all pass the limit.
    const job = await store.insertJob({
      id: jobId,
      orgId,
      createdBy: effectiveActorId(actor),
      source: source as ImportSource,
      fileName: fileName!,
      zipKey,
      zipSize: declared!,
      parentId,
      now: new Date(),
    });
    if (!job) {
      return errorResponse(
        IMPORT_ERROR_CODES.TOO_MANY_IMPORTS,
        `At most ${IMPORT_ACTIVE_MAX} imports (${IMPORT_ACTIVE_PER_PERSON_MAX} of them yours) can run at once in a workspace`,
        429,
        requestId,
      );
    }
    const release = async () => {
      await files.delete([zipKey]).catch(() => undefined);
      await store.deleteJob(jobId).catch(() => undefined);
    };
    let received = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > declared! || received > IMPORT_ZIP_MAX_BYTES) {
          controller.error(new TooLarge());
          return;
        }
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (received !== declared) controller.error(new TooLarge());
      },
    });
    try {
      await files.put(zipKey, ctx.request.body!.pipeThrough(counter), declared!, "application/zip");
    } catch (err) {
      await release();
      if (err instanceof TooLarge) {
        return validationError(requestId, { "content-length": ["Declared Content-Length did not match the uploaded body"] });
      }
      return unavailable(requestId);
    }
    if (received !== declared) {
      await release();
      return validationError(requestId, { "content-length": ["Declared Content-Length did not match the uploaded body"] });
    }

    await appendImportEvent(executor, job, "import.started", `Started importing "${job.fileName}"`, {}, requestId).catch(() => false);
    try {
      await startImportJob(ctx.env, jobId);
    } catch {
      // The job is recorded; a later start (or the next import's) is not the
      // caller's problem. It shows as queued until it runs.
    }
    return successResponse({ importJob: toPublicImportJob(job) }, requestId, 202);
  });
}

export async function handleListImports(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  if (!isPerson(ctx)) return denied(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  return withDatabase(bindings.db, requestId, async (_repo, executor) => {
    const jobs = await createImportStore(executor).listJobs(orgId, actor.subjectId, LIST_LIMIT);
    return successResponse({ importJobs: jobs.map(toPublicImportJob) }, requestId);
  });
}

async function ownJob(ctx: RouteContext, jobId: Uuid, executor: Parameters<typeof createImportStore>[0]) {
  const job = await createImportStore(executor).getJob(jobId);
  if (!job || job.orgId !== ctx.orgId || job.createdBy !== ctx.actor.subjectId) return null;
  return job;
}

export async function handleGetImport(ctx: RouteContext, jobId: Uuid): Promise<Response> {
  const { requestId } = ctx;
  if (!isPerson(ctx)) return denied(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  return withDatabase(bindings.db, requestId, async (_repo, executor) => {
    const job = await ownJob(ctx, jobId, executor);
    if (!job) return pageNotFound(requestId);
    return successResponse({ importJob: toPublicImportJob(job) }, requestId);
  });
}

export async function handleCancelImport(ctx: RouteContext, jobId: Uuid): Promise<Response> {
  const { requestId } = ctx;
  if (!isPerson(ctx)) return denied(requestId);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  return withDatabase(bindings.db, requestId, async (_repo, executor) => {
    const job = await ownJob(ctx, jobId, executor);
    if (!job) return pageNotFound(requestId);
    const store = createImportStore(executor);
    const now = new Date();
    const canceled = await store.updateJob(job.id, { state: "canceled", finishedAt: now.toISOString() }, now);
    if (!canceled) {
      return errorResponse(IMPORT_ERROR_CODES.IMPORT_FINISHED, "The import has already finished", 409, requestId);
    }
    // The zip goes now; the object's next alarm, if any, sees the state and stops.
    await resolveFileStore(ctx.env)?.delete([job.zipKey]).catch(() => undefined);
    const after = (await store.getJob(job.id)) ?? job;
    return successResponse({ importJob: toPublicImportJob(after) }, requestId);
  });
}
