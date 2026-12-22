/**
 * Settings → Import (KR-5): what the screen decides without React. A folder
 * of Markdown is zipped in the browser (fflate, stored, not compressed: the
 * server inflates nothing then) and uploaded like a zip.
 */

import { zipSync } from "fflate";
import type { PublicImportJob } from "@saas/contracts/imports";
import { IMPORT_ZIP_MAX_BYTES } from "@saas/contracts/imports";

export interface PickedFile {
  /** `webkitRelativePath`, or the name for a single file. */
  path: string;
  bytes: Uint8Array;
}

/** What is worth sending from a picked folder: Markdown and images, not dotfiles. */
export function isImportableFile(path: string): boolean {
  if (path.split("/").some((s) => s.startsWith(".") || s === "node_modules" || s === "__MACOSX")) return false;
  return /\.(md|markdown|png|jpe?g|gif|webp|avif)$/i.test(path);
}

export class FolderTooLargeError extends Error {}

/** The picked folder as one zip, with paths as picked; too large to upload throws. */
export function zipFolder(files: readonly PickedFile[]): Uint8Array {
  let total = 0;
  const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
  for (const file of files) {
    if (!isImportableFile(file.path)) continue;
    total += file.bytes.byteLength;
    if (total > IMPORT_ZIP_MAX_BYTES) throw new FolderTooLargeError("The folder is larger than 100 MB");
    entries[file.path] = [file.bytes, { level: 0 }];
  }
  return zipSync(entries);
}

export function isActiveImport(job: Pick<PublicImportJob, "state">): boolean {
  return job.state === "queued" || job.state === "running";
}

/** The line under a job: "Reading the zip…", "37 of 50", "Done", … */
export function importStatusLabel(job: Pick<PublicImportJob, "state" | "total" | "done">): string {
  switch (job.state) {
    case "queued":
      return "Waiting to start";
    case "running":
      return job.total === 0 ? "Reading the zip…" : `${job.done} of ${job.total}`;
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "canceled":
      return "Canceled";
  }
}

/** Progress from 0 to 1, for the bar. */
export function importProgress(job: Pick<PublicImportJob, "state" | "total" | "done">): number {
  if (job.state === "done") return 1;
  if (job.total <= 0) return 0;
  return Math.min(1, Math.max(0, job.done / job.total));
}

export function importSourceLabel(source: PublicImportJob["source"]): string {
  return source === "notion" ? "Notion" : "Markdown";
}

/** "1 problem" / "12 problems". */
export function problemCount(n: number): string {
  return `${n} ${n === 1 ? "problem" : "problems"}`;
}
