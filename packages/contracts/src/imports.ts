// keeper-release KR-4: import jobs. A zip is uploaded once, stored in R2, and
// turned into pages by a Durable Object alarm a small step at a time
// (apps/pages-worker/src/imports/). Every page it makes is an ordinary page,
// written through the same merge a person's edits go through.

/** Where the zip came from. `notion` is Notion's "Markdown & CSV" export (KR-5). */
export const IMPORT_SOURCES = ["markdown", "notion"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export const IMPORT_STATES = ["queued", "running", "done", "failed", "canceled"] as const;
export type ImportState = (typeof IMPORT_STATES)[number];

/**
 * The largest zip accepted. Cloudflare refuses request bodies over 100 MB on
 * the plan Keeper runs on, so the design's 500 MB cannot arrive in one upload.
 */
export const IMPORT_ZIP_MAX_BYTES = 100 * 1024 * 1024;

/** Entries a zip may hold, directories included. */
export const IMPORT_ENTRIES_MAX = 10_000;

/** A Markdown (or CSV) entry inflates to at most this; a page holds at most 1 MB anyway. */
export const IMPORT_TEXT_ENTRY_MAX_BYTES = 1024 * 1024;

/** An imported image is at most this (below the 50 MB upload limit: it is held in memory twice). */
export const IMPORT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** All the CSVs of one export together (KR-5): a database's rows are items, so they are also held to `IMPORT_ENTRIES_MAX`. */
export const IMPORT_CSV_TOTAL_MAX_BYTES = 16 * 1024 * 1024;

/** Links and images one imported page may point at; past this, links keep only their text. */
export const IMPORT_LINKS_MAX = 2_000;

/** Every entry of one zip, inflated, adds up to at most this. */
export const IMPORT_INFLATED_TOTAL_MAX_BYTES = 1024 * 1024 * 1024;

/** Imports one workspace may have queued or running at once. */
export const IMPORT_ACTIVE_MAX = 3;

/** Of those, one member's. */
export const IMPORT_ACTIVE_PER_PERSON_MAX = 2;

/** A queued or running job that has not moved for this long is failed by the daily sweep. */
export const IMPORT_STALE_MS = 60 * 60 * 1000;

/** Error lines a job keeps; `errorCount` counts them all. */
export const IMPORT_ERRORS_MAX = 100;

export interface ImportErrorLine {
  /** The entry's path inside the zip ("" for the zip itself). */
  path: string;
  reason: string;
}

export interface PublicImportJob {
  /** `imp_<32 hex>` */
  id: string;
  source: ImportSource;
  state: ImportState;
  /** The uploaded zip's name. */
  fileName: string;
  /** Where the imported tree goes; null = top level. */
  parentId: string | null;
  /** The page made for the import's top, once made. */
  rootPageId: string | null;
  /** Entries planned (pages, images, …) and entries finished. 0 until the zip is read. */
  total: number;
  done: number;
  errorCount: number;
  errors: ImportErrorLine[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface ImportJobResponse {
  importJob: PublicImportJob;
}

export interface ListImportJobsResponse {
  importJobs: PublicImportJob[];
}

export const IMPORT_ERROR_CODES = {
  /** More than `IMPORT_ACTIVE_MAX` imports queued or running in the workspace. */
  TOO_MANY_IMPORTS: "too_many_imports",
  /** The job is already done, failed or canceled. */
  IMPORT_FINISHED: "import_finished",
} as const;
