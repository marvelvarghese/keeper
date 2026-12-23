import {
  FILE_MAX_BYTES,
  FILE_URL_PREFIX,
  FILE_URL_TTL_SECONDS,
  PAGE_ERROR_CODES,
  type DeleteFilesResponse,
  type FileKind,
} from "@saas/contracts/pages";
import type { Uuid } from "@saas/db/ids";
import { selectWhereIn } from "@saas/db/d1";
import { withheldSnapshotFiles } from "@saas/db/meetings";
import { effectiveActorId, isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { signFileUrl, verifyFileUrlSignature } from "../files/signing.js";
import type { FileStoreRange } from "../files/store.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { takePicturesOut } from "../doc/merge.js";
import { roomBroadcast, roomSaved } from "../room-broadcast.js";
import { filePublicId, orgPublicId, pagePublicId, parseFilePublicId, parseOrgPublicId } from "../ids.js";
import { toPublicFile } from "../present.js";
import {
  appendFileEvent,
  pageInTrash,
  pageNotFound,
  readSmallJsonObject,
  resolveFileStore,
  unavailable,
  withDatabase,
  type RouteContext,
} from "./shared.js";

const FILE_NAME_MAX = 255;
const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

/** Only these raster image and video types are ever served `inline` (KF-D). */
const INLINE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "video/mp4",
  "video/webm",
]);

class UploadStreamError extends Error {
  readonly code: "too_large" | "length_mismatch";
  constructor(code: "too_large" | "length_mismatch", message: string) {
    super(message);
    this.code = code;
  }
}

/** Over its binding; the edge forwards no such header. */
function fromMeetingsWorker(request: Request): boolean {
  return request.headers.get("x-internal-caller") === "meetings-worker" && new URL(request.url).hostname === "pages.internal";
}

function parseMime(raw: string | null): string | null {
  if (!raw) return null;
  const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!base || !MIME_RE.test(base)) return null;
  return base;
}

function classifyKind(mime: string): FileKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

function parseFileName(raw: string | null): { ok: true; name: string } | { ok: false } {
  if (raw === null || raw.trim() === "") return { ok: true, name: "untitled" };
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return { ok: false };
  }
  // Strip control characters and path separators so Content-Disposition is safe.
  const cleaned = decoded
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[/\\]/g, "_")
    .trim();
  const finalName = cleaned.length > 0 ? cleaned : "untitled";
  if (finalName.length > FILE_NAME_MAX) return { ok: false };
  return { ok: true, name: finalName };
}

function buildContentDisposition(mime: string, name: string): string {
  const disposition = INLINE_MIMES.has(mime) ? "inline" : "attachment";
  // ASCII fallback for legacy clients; RFC 5987 UTF-8 filename* for modern ones.
  const ascii = name.replace(/["\\\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function parseByteRange(
  header: string | null,
  totalSize: number,
): { kind: "none" } | { kind: "ok"; range: FileStoreRange; end: number } | { kind: "unsatisfiable" } {
  if (!header) return { kind: "none" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { kind: "none" };
  const [, startStr, endStr] = match;
  if (totalSize === 0) return { kind: "unsatisfiable" };
  if (startStr === "" && endStr === "") return { kind: "unsatisfiable" };

  let start: number;
  let end: number;
  if (startStr === "") {
    // Suffix byte range: bytes=-N
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === "" ? totalSize - 1 : Number(endStr);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return { kind: "unsatisfiable" };
    if (start >= totalSize || start > end) return { kind: "unsatisfiable" };
    if (end >= totalSize) end = totalSize - 1;
  }
  return { kind: "ok", range: { offset: start, length: end - start + 1 }, end };
}

// ── POST /v1/organizations/{org}/pages/{id}/files ────────────

export async function handleUploadFile(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const store = resolveFileStore(ctx.env);
  if (!store) return unavailable(requestId);

  const mime = parseMime(ctx.request.headers.get("content-type"));
  if (!mime) {
    return errorResponse(
      PAGE_ERROR_CODES.UNSUPPORTED_MEDIA,
      "Content-Type must be a valid MIME type",
      415,
      requestId,
    );
  }

  const lengthHeader = ctx.request.headers.get("content-length");
  if (lengthHeader === null || !/^\d+$/.test(lengthHeader.trim())) {
    return validationError(requestId, { "content-length": ["Content-Length header is required"] });
  }
  const declaredLength = Number(lengthHeader.trim());
  if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
    return validationError(requestId, { "content-length": ["Content-Length must be a non-negative integer"] });
  }
  if (declaredLength > FILE_MAX_BYTES) {
    return errorResponse(
      PAGE_ERROR_CODES.FILE_TOO_LARGE,
      `Files can be at most ${FILE_MAX_BYTES} bytes`,
      413,
      requestId,
      { maxBytes: FILE_MAX_BYTES },
    );
  }

  const parsedName = parseFileName(ctx.request.headers.get("x-file-name"));
  if (!parsedName.ok) {
    return validationError(requestId, {
      "x-file-name": [`Must be a URI-encoded file name of at most ${FILE_NAME_MAX} characters`],
    });
  }

  // KY-1: meetings-worker chooses the id, to know the file before it is made. No one else's is read.
  const givenId = fromMeetingsWorker(ctx.request) ? parseFilePublicId(ctx.request.headers.get("x-file-id") ?? "") : null;

  if (declaredLength > 0 && !ctx.request.body) {
    return validationError(requestId, {
      "content-length": ["Declared Content-Length did not match the uploaded body"],
    });
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.update", requestId, pageId))) {
    return denied(requestId);
  }

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const page = await repo.getPage(orgId, pageId);
    if (!page.ok) {
      return page.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    }
    if (page.value.trashedAt) return pageInTrash(requestId);

    const fileId = givenId ?? (crypto.randomUUID() as Uuid);
    const r2Key = `files/${orgId}/${fileId}`;
    const kind = classifyKind(mime);

    let totalBytes = 0;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        totalBytes += chunk.byteLength;
        if (totalBytes > FILE_MAX_BYTES || totalBytes > declaredLength) {
          controller.error(
            new UploadStreamError(
              "too_large",
              totalBytes > FILE_MAX_BYTES
                ? `Files can be at most ${FILE_MAX_BYTES} bytes`
                : "Uploaded body exceeded declared Content-Length",
            ),
          );
          return;
        }
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (totalBytes !== declaredLength) {
          controller.error(
            new UploadStreamError(
              "length_mismatch",
              "Declared Content-Length did not match the uploaded body",
            ),
          );
        }
      },
    });

    const sourceStream =
      ctx.request.body ??
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      });

    const countedStream = sourceStream.pipeThrough(counter);

    try {
      await store.put(r2Key, countedStream, declaredLength, mime);
    } catch (err: unknown) {
      await store.delete([r2Key]).catch(() => undefined);
      if (err instanceof UploadStreamError) {
        if (err.code === "too_large") {
          return errorResponse(PAGE_ERROR_CODES.FILE_TOO_LARGE, err.message, 413, requestId, {
            maxBytes: FILE_MAX_BYTES,
          });
        }
        return validationError(requestId, { "content-length": [err.message] });
      }
      return unavailable(requestId);
    }

    // Defensive check in case a custom store didn't propagate a flush error.
    if (totalBytes !== declaredLength) {
      await store.delete([r2Key]).catch(() => undefined);
      return validationError(requestId, {
        "content-length": ["Declared Content-Length did not match the uploaded body"],
      });
    }

    // Re-check confinement after streaming to R2 so a concurrent move out of
    // the confined tree cannot leave an attached file outside the subtree.
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) {
      await store.delete([r2Key]).catch(() => undefined);
      return denied(requestId);
    }

    const created = await repo.createFile({
      id: fileId,
      orgId,
      pageId,
      r2Key,
      name: parsedName.name,
      mime,
      size: totalBytes,
      kind,
      actor: effectiveActorId(actor),
      createdAt: new Date(),
    });
    if (!created.ok) {
      await store.delete([r2Key]).catch(() => undefined);
      if (created.error.kind === "conflict") return pageInTrash(requestId);
      return unavailable(requestId);
    }

    await appendFileEvent(
      executor,
      ctx,
      "file.uploaded",
      created.value,
      `Uploaded file "${created.value.name}"`,
    ).catch(() => false);

    return successResponse({ file: toPublicFile(created.value) }, requestId, 201);
  });
}

// ── GET /v1/organizations/{org}/files/{fileId} ───────────────

export async function handleGetFile(ctx: RouteContext, fileId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const secret = ctx.env.FILE_URL_SECRET;
  if (!secret) return unavailable(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const file = await repo.getFile(orgId, fileId);
    if (!file.ok) {
      return file.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    }

    const allowed = await isAllowed(
      bindings,
      actor,
      orgId,
      "page.read",
      requestId,
      file.value.pageId as Uuid,
    );
    if (!allowed) return denied(requestId);
    if (!(await isPageAllowedForAgent(repo, orgId, actor, file.value.pageId as Uuid))) {
      return denied(requestId);
    }

    // KY-1: a picture of a recording that the workspace keeps to who recorded it.
    if ((await withheldSnapshotFiles(executor, orgId, [file.value.id], actor.subjectId)).size > 0) return denied(requestId);

    const nowSec = Math.floor(Date.now() / 1000);
    const exp = nowSec + FILE_URL_TTL_SECONDS;
    const publicId = filePublicId(file.value.id);
    const sig = await signFileUrl(secret, publicId, orgPublicId(file.value.orgId), exp);
    const origin = ctx.env.PUBLIC_API_ORIGIN?.replace(/\/$/, "") || new URL(ctx.request.url).origin;
    const downloadUrl = `${origin}/v1/files/${publicId}/content?exp=${exp}&sig=${sig}`;

    return successResponse(
      {
        file: toPublicFile(file.value),
        downloadUrl,
        expiresAt: new Date(exp * 1000).toISOString(),
      },
      requestId,
    );
  });
}

// ── POST /v1/internal/pages/files/delete (KY-1) ──────────────

const DELETE_FILES_MAX = 100;

/** Only meetings-worker asks, over its binding, once it has checked who may delete what was recorded. */
export async function handleDeleteFiles(request: Request, env: Env, requestId: string, execution?: ExecutionContext): Promise<Response> {
  if (!fromMeetingsWorker(request)) return pageNotFound(requestId);
  const store = resolveFileStore(env);
  if (!env.PLATFORM_DB || !store) return unavailable(requestId);
  const body = await readSmallJsonObject(request, requestId);
  if (body instanceof Response) return body;
  const orgId = typeof body.orgId === "string" ? parseOrgPublicId(body.orgId) : null;
  const ids = Array.isArray(body.fileIds) && body.fileIds.length <= DELETE_FILES_MAX ? body.fileIds.map((id) => (typeof id === "string" ? parseFilePublicId(id) : null)) : [null];
  if (!orgId || ids.some((id) => id === null)) return validationError(requestId, { body: [`Must be an organization and at most ${DELETE_FILES_MAX} files`] });
  const by = typeof body.by === "string" ? body.by : null;
  return withDatabase(env.PLATFORM_DB, requestId, async (repo, executor) => {
    const homes = await selectWhereIn<{ id: string; page_id: string }>(executor, ids, (list) => `SELECT id, page_id FROM kp_files WHERE org_id = $1 AND id IN (${list})`, [orgId]);
    const keys = await repo.deleteFiles(orgId, ids as Uuid[], new Date());
    if (!keys.ok) return unavailable(requestId);
    // The bytes last: if this fails the same call again takes them.
    try {
      if (keys.value.length > 0) await store.delete(keys.value);
    } catch {
      return unavailable(requestId);
    }
    // KY-2: then the blocks of their own page that showed them. The files are gone either way.
    const urls = new Map<string, Set<string>>();
    if (by) for (const { id, page_id } of homes) urls.set(page_id, (urls.get(page_id) ?? new Set()).add(`${FILE_URL_PREFIX}${filePublicId(id)}`));
    for (const [pageId, shown] of urls) {
      const page = new Request(`https://pages.internal/v1/organizations/${orgPublicId(orgId)}/pages/${pagePublicId(pageId)}/files`);
      const actor = { subjectId: by!, subjectType: "user", via: "meetings-worker" };
      const settle = () => roomSaved({ request: page, env, requestId });
      const taken = await takePicturesOut(executor, { orgId, pageId: pageId as Uuid, urls: shown, actor, settle }, { repo, onApplied: roomBroadcast({ request: page, env, requestId, actor, orgId, execution }) });
      // Someone kept writing, or storage failed: asked again, it works. A page in the trash, or one that cannot be read, stays as it is.
      if (!taken.ok && (taken.error === "conflict" || taken.error === "internal")) return unavailable(requestId);
    }
    return successResponse({ deleted: ids.length, ...(by ? { outOfPage: true } : {}) } satisfies DeleteFilesResponse, requestId);
  });
}

// ── GET /v1/files/{fileId}/content?exp=...&sig=... ───────────

export async function handleGetFileContent(
  request: Request,
  env: Env,
  requestId: string,
  rawFileId: string,
): Promise<Response> {
  if (!env.PLATFORM_DB || !env.FILE_URL_SECRET) return unavailable(requestId);
  const store = resolveFileStore(env);
  if (!store) return unavailable(requestId);

  const fileId = parseFilePublicId(rawFileId);
  if (!fileId) return pageNotFound(requestId);

  const url = new URL(request.url);
  const expParam = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");
  if (!expParam || !/^\d+$/.test(expParam) || !sig) return pageNotFound(requestId);

  const exp = Number(expParam);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(exp) || exp <= nowSec) return pageNotFound(requestId);

  return withDatabase(env.PLATFORM_DB, requestId, async (repo) => {
    const file = await repo.getFileById(fileId);
    if (!file.ok) {
      return file.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    }

    const valid = await verifyFileUrlSignature(
      env.FILE_URL_SECRET!,
      filePublicId(file.value.id),
      orgPublicId(file.value.orgId),
      exp,
      sig,
    );
    if (!valid) return pageNotFound(requestId);

    const parsedRange = parseByteRange(request.headers.get("range"), file.value.size);
    if (parsedRange.kind === "unsatisfiable") {
      return new Response(null, {
        status: 416,
        headers: {
          "content-range": `bytes */${file.value.size}`,
          "x-request-id": requestId,
        },
      });
    }

    const obj = await store.get(
      file.value.r2Key,
      parsedRange.kind === "ok" ? parsedRange.range : undefined,
    );
    if (!obj) return pageNotFound(requestId);

    const maxAge = Math.max(0, exp - nowSec);
    const headers = new Headers({
      "content-type": file.value.mime,
      "content-disposition": buildContentDisposition(file.value.mime, file.value.name),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": `private, max-age=${maxAge}`,
      "accept-ranges": "bytes",
      "x-request-id": requestId,
    });
    if (obj.etag) headers.set("etag", obj.etag);

    if (parsedRange.kind === "ok") {
      headers.set(
        "content-range",
        `bytes ${parsedRange.range.offset}-${parsedRange.end}/${file.value.size}`,
      );
      headers.set("content-length", String(parsedRange.range.length));
      return new Response(obj.body, { status: 206, headers });
    }

    headers.set("content-length", String(file.value.size));
    return new Response(obj.body, { status: 200, headers });
  });
}
