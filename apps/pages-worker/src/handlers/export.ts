// KR-6: GET /v1/organizations/{org}/pages/{id}/export?format=markdown|html&subtree=0|1
//
// One page answers as a file; with subtree=1, the page and every page under
// it that the caller can read, as a zip streamed as it is built (pages, their
// files from R2, databases as CSV). A page the caller cannot read is left out
// with everything under it, so nothing is placed outside where it belongs.

import { appendEventAboutPage } from "../unnamed-events.js";
import { Zip, ZipPassThrough } from "fflate";
import { blocksToHtml, htmlDocument } from "@saas/blocks/html";
import { blocksToMarkdown, type MarkdownBlock } from "@saas/blocks/markdown";
import { COMPUTED_PROPERTY_TYPES } from "@saas/contracts/databases";
import { createDatabasesRepository } from "@saas/db/databases";
import { createSqlExecutor, selectWhereIn, type SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { withheldSnapshotFiles } from "@saas/db/meetings";
import { filterReadable } from "../access.js";
import { effectiveActorId, effectiveActorType, isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { readPageContent } from "../doc/merge.js";
import {
  databaseCsv,
  layOut,
  markdownFile,
  relativePath,
  rewriteForExport,
  safeFileName,
  type ExportFile,
  type ExportPage,
} from "../export/build.js";
import type { FileStore } from "../files/store.js";
import { errorResponse, validationError } from "../http.js";
import { filePublicId, orgPublicId, pagePublicId } from "../ids.js";
import { pageNotFound, resolveFileStore, unavailable, withDatabase, type RouteContext } from "./shared.js";
import { refusedBySetting } from "./workspace-settings.js";

/** Pages one export may hold; past this, 413. */
export const EXPORT_PAGES_MAX = 500;
/** Bytes of files one export may carry; past this, 413. */
export const EXPORT_FILE_BYTES_MAX = 200 * 1024 * 1024;
/** Files one export may carry; past this, 413 (each is a read from R2). */
export const EXPORT_FILES_MAX = 2_000;

type Format = "markdown" | "html";

function attachment(name: string): string {
  const ascii = name.replace(/["\\\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function tooLarge(requestId: string, message: string, details: Record<string, unknown>): Response {
  return errorResponse("export_too_large", message, 413, requestId, details);
}

export async function handleExportPage(ctx: RouteContext, pageId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const url = new URL(ctx.request.url);
  const format = (url.searchParams.get("format") ?? "markdown") as Format;
  const subtree = url.searchParams.get("subtree") === "1";
  if (format !== "markdown" && format !== "html") return validationError(requestId, { format: ["Must be markdown or html"] });

  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId, pageId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    if (!(await isPageAllowedForAgent(repo, orgId, actor, pageId))) return denied(requestId);
    const root = await repo.getPage(orgId, pageId);
    if (!root.ok) return root.error.kind === "not_found" ? pageNotFound(requestId) : unavailable(requestId);
    if (root.value.trashedAt) return pageNotFound(requestId);
    // KT-5: for everyone who can read the page: people, agents and API keys.
    const refused = await refusedBySetting(executor, ctx, "exportAllowed");
    if (refused) return refused;

    // The pages: the root alone, or its live subtree the caller can read.
    let pages: ExportPage[] = [
      { id: root.value.id, publicId: pagePublicId(root.value.id), parentId: null, kind: root.value.kind, title: root.value.title },
    ];
    if (subtree) {
      const rows = (
        await executor.execute<{ id: string; parent_id: string | null; kind: string; title: string }>(
          // The walk stops itself one page past the cap, however wide the tree.
          `WITH RECURSIVE sub(id, depth) AS (
             SELECT id, 0 FROM kp_pages WHERE org_id = $1 AND id = $2
             UNION ALL
             SELECT p.id, sub.depth + 1 FROM kp_pages p JOIN sub ON p.parent_id = sub.id
              WHERE p.org_id = $1 AND p.trashed_at IS NULL AND sub.depth < 64
             LIMIT ${EXPORT_PAGES_MAX + 1}
           )
           SELECT p.id, p.parent_id, p.kind, p.title FROM sub JOIN kp_pages p ON p.id = sub.id AND p.org_id = $1
            ORDER BY sub.depth, p.parent_id, p.position, p.id LIMIT ${EXPORT_PAGES_MAX + 1}`,
          [orgId, pageId],
        )
      ).rows;
      if (rows.length > EXPORT_PAGES_MAX) {
        return tooLarge(requestId, `An export can hold at most ${EXPORT_PAGES_MAX} pages`, { maxPages: EXPORT_PAGES_MAX });
      }
      const readable = await filterReadable(bindings, actor, orgId, rows, (r) => r.id, requestId);
      const kept = new Set<string>();
      pages = [];
      for (const row of readable) {
        // Walk order is parents first: a page whose parent was left out goes too.
        if (row.id !== pageId && (row.parent_id === null || !kept.has(row.parent_id))) continue;
        // A confined agent: the root passed isPageAllowedForAgent above, and
        // everything under a page inside its root is inside it too.
        kept.add(row.id);
        pages.push({ id: row.id, publicId: pagePublicId(row.id), parentId: row.id === pageId ? null : row.parent_id, kind: row.kind, title: row.title });
      }
    }

    const byPublic = new Map(pages.map((p) => [p.publicId, p]));
    const titleOf = (publicId: string) => byPublic.get(publicId)?.title || "Untitled";
    const ext = format === "markdown" ? ".md" : ".html";

    if (!subtree) {
      const blocks = await contentOf(executor, orgId, root.value.id as Uuid);
      if (blocks === null) return unavailable(requestId);
      const title = root.value.title || "Untitled";
      const body =
        format === "markdown"
          ? markdownFile(title, blocksToMarkdown(rewriteForExport(blocks, { from: "", pagePath: () => null, pageTitle: titleOf, filePath: () => null }), { includeBlockIds: false }))
          : htmlDocument(title, blocksToHtml(blocks, { pageTitle: titleOf }));
      await recordExport(executor, ctx, root.value.id, title, format, 1);
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": format === "markdown" ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8",
          "content-disposition": attachment(`${safeFileName(title)}${ext}`),
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox",
          "cache-control": "no-store",
          "x-request-id": requestId,
        },
      });
    }

    // The files on the exported pages, and their size.
    const onPages = await selectWhereIn<{ id: string; page_id: string; name: string; size: number; r2_key: string }>(
      executor,
      pages.map((p) => p.id),
      (list) => `SELECT id, page_id, name, size, r2_key FROM kp_files WHERE org_id = $1 AND deleted_at IS NULL AND page_id IN (${list})`,
      [orgId],
    );
    // KY-1: but for pictures of recordings kept to who recorded them.
    const withheld = await withheldSnapshotFiles(executor, orgId, onPages.map((f) => f.id), actor.subjectId);
    const fileRows = onPages.filter((f) => !withheld.has(f.id));
    if (fileRows.length > EXPORT_FILES_MAX) {
      return tooLarge(requestId, `An export can carry at most ${EXPORT_FILES_MAX} files`, { maxFiles: EXPORT_FILES_MAX });
    }
    const fileBytes = fileRows.reduce((n, f) => n + Number(f.size), 0);
    if (fileBytes > EXPORT_FILE_BYTES_MAX) {
      return tooLarge(requestId, `An export can carry at most ${EXPORT_FILE_BYTES_MAX / (1024 * 1024)} MB of files`, { maxBytes: EXPORT_FILE_BYTES_MAX });
    }
    const files: Array<ExportFile & { r2Key: string }> = fileRows.map((f) => ({ publicId: filePublicId(f.id), pageId: f.page_id, name: f.name, r2Key: f.r2_key }));
    const layout = layOut(pages, files, root.value.id);
    const store = resolveFileStore(ctx.env);
    if (files.length > 0 && !store) return unavailable(requestId);

    const pathOf = (page: ExportPage) => `${layout.base.get(page.id)!}${page.kind === "database" ? ".csv" : ext}`;
    const pagePath = (publicId: string) => {
      const page = byPublic.get(publicId);
      return page ? pathOf(page) : null;
    };
    const filePath = (publicId: string) => layout.files.get(publicId) ?? null;
    const zipName = `${safeFileName(root.value.title)}.zip`;
    await recordExport(executor, ctx, root.value.id, root.value.title, format, pages.length);

    const env = ctx.env;
    async function* entries(): AsyncGenerator<{ path: string; chunk: Uint8Array; last: boolean }> {
      const encoder = new TextEncoder();
      const exec = createSqlExecutor(env.PLATFORM_DB!);
      try {
        for (const page of pages) {
          const path = pathOf(page);
          if (page.kind === "database") {
            yield { path, chunk: encoder.encode(await csvFor(exec, orgId, page, pages)), last: true };
            continue;
          }
          const blocks = await contentOf(exec, orgId, page.id as Uuid);
          // A page that cannot be read now fails the download rather than arriving empty.
          if (blocks === null) throw new Error("A page could not be read");
          const links = { from: path, pagePath, pageTitle: titleOf, filePath };
          const body =
            format === "markdown"
              ? markdownFile(page.title, blocksToMarkdown(rewriteForExport(blocks, links), { includeBlockIds: false }))
              : htmlDocument(
                  page.title,
                  blocksToHtml(blocks, {
                    pageTitle: titleOf,
                    pageHref: (id) => {
                      const to = pagePath(id);
                      return to ? relativePath(path, to) : null;
                    },
                    fileHref: (id) => {
                      const to = filePath(id);
                      return to ? relativePath(path, to) : null;
                    },
                  }),
                );
          yield { path, chunk: encoder.encode(body), last: true };
        }
        for (const file of files) {
          const path = layout.files.get(file.publicId);
          if (!path) continue;
          yield* fileChunks(store!, file.r2Key, path);
        }
      } finally {
        await exec.dispose();
      }
    }

    return new Response(zipStream(entries()), {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": attachment(zipName),
        "cache-control": "no-store",
        "x-request-id": requestId,
      },
    });
  });
}

async function contentOf(executor: SqlExecutor, orgId: Uuid, pageId: Uuid): Promise<MarkdownBlock[] | null> {
  const content = await readPageContent(executor, { orgId, pageId });
  return content.ok ? (content.value.blocks as MarkdownBlock[]) : null;
}

async function csvFor(executor: SqlExecutor, orgId: Uuid, database: ExportPage, pages: readonly ExportPage[]): Promise<string> {
  const dbs = createDatabasesRepository(executor);
  const properties = await dbs.listProperties(orgId, database.id);
  const rows = pages.filter((p) => p.parentId === database.id && p.kind === "row");
  const values = await dbs.readValues(orgId, rows.map((r) => r.id));
  const writable = (properties.ok ? properties.value : []).filter((p) => !COMPUTED_PROPERTY_TYPES.has(p.type));
  return databaseCsv(
    writable,
    rows.map((r) => ({ title: r.title, values: values.ok ? values.value.get(r.id) : undefined })),
  );
}

async function* fileChunks(store: FileStore, key: string, path: string): AsyncGenerator<{ path: string; chunk: Uint8Array; last: boolean }> {
  const object = await store.get(key);
  if (!object) return;
  const reader = object.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.length > 0) yield { path, chunk: value, last: false };
  }
  yield { path, chunk: new Uint8Array(0), last: true };
}

/**
 * The zip, built as it is read: each pull takes one chunk from the entries
 * and pushes it through fflate, stored (the files are already compressed or
 * small), so memory holds about one chunk at a time.
 */
function zipStream(source: AsyncGenerator<{ path: string; chunk: Uint8Array; last: boolean }>): ReadableStream<Uint8Array> {
  let out: ReadableStreamDefaultController<Uint8Array> | null = null;
  const zip = new Zip((err, data, final) => {
    if (err) {
      out?.error(err);
      return;
    }
    if (data.length > 0) out?.enqueue(data);
    if (final) out?.close();
  });
  let current: { path: string; entry: ZipPassThrough } | null = null;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        out = controller;
        try {
          const next = await source.next();
          if (next.done) {
            zip.end();
            return;
          }
          const { path, chunk, last } = next.value;
          if (!current || current.path !== path) {
            current = { path, entry: new ZipPassThrough(path) };
            zip.add(current.entry);
          }
          current.entry.push(chunk, last);
          if (last) current = null;
        } catch (err) {
          controller.error(err);
          await source.return(undefined).catch(() => undefined);
        }
      },
      async cancel() {
        await source.return(undefined).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

async function recordExport(executor: SqlExecutor, ctx: RouteContext, pageId: string, title: string, format: Format, pages: number): Promise<void> {
  await appendEventAboutPage(executor, { pageId }, {
      event: {
        id: crypto.randomUUID(),
        type: "page.exported",
        version: 1,
        source: "pages-worker",
        occurredAt: new Date(),
        actorType: effectiveActorType(ctx.actor),
        actorId: effectiveActorId(ctx.actor),
        orgId: ctx.orgId,
        subjectKind: "page",
        subjectId: pageId,
        subjectName: title || "Untitled",
        requestId: ctx.requestId,
        payload: { pageId: pagePublicId(pageId), orgId: orgPublicId(ctx.orgId), format, pages },
      },
      audit: { id: crypto.randomUUID(), category: "pages", description: `Exported "${title || "Untitled"}" as ${format === "markdown" ? "Markdown" : "HTML"}` },
    })
    .catch(() => undefined);
}

