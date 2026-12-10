import { FILE_MAX_BYTES, FILE_URL_PREFIX } from "@saas/contracts/pages";

export const FILE_TOO_LARGE_MESSAGE = "Files can be up to 50 MB";
export const FILE_URL_REFRESH_MARGIN_MS = 5 * 60 * 1000;

const FILE_ID_RE = /^file_[0-9a-f]{32}$/;

/** Extract `file_<32hex>` from a `keeper://file/file_<32hex>` URI, or null. */
export function parseKeeperFileId(url: string): string | null {
  if (!url.startsWith(FILE_URL_PREFIX)) return null;
  const id = url.slice(FILE_URL_PREFIX.length);
  return FILE_ID_RE.test(id) ? id : null;
}

export function validateUploadSize(file: { size: number }): { ok: true } | { ok: false; message: string } {
  if (file.size > FILE_MAX_BYTES) {
    return { ok: false, message: FILE_TOO_LARGE_MESSAGE };
  }
  return { ok: true };
}

export interface FileUrlCache {
  resolve(orgId: string, url: string): Promise<string>;
  clear(): void;
}

interface CacheEntry {
  downloadUrl: string;
  expiresAtMs: number;
}

/**
 * In-memory cache of signed file download URLs, keyed by `(orgId, fileId)`.
 * Keeps a signed URL until five minutes before it expires, and deduplicates
 * concurrent lookups for the same file. Non-`keeper://file/` URLs pass through.
 */
export function createFileUrlCache(
  fetchFile: (orgId: string, fileId: string) => Promise<{ downloadUrl: string; expiresAt: string }>,
  now: () => number = () => Date.now(),
): FileUrlCache {
  const entries = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<string>>();

  return {
    async resolve(orgId, url) {
      const fileId = parseKeeperFileId(url);
      if (!fileId) return url;

      const key = `${orgId}:${fileId}`;
      const cached = entries.get(key);
      if (cached && cached.expiresAtMs - now() > FILE_URL_REFRESH_MARGIN_MS) {
        return cached.downloadUrl;
      }

      const pending = inflight.get(key);
      if (pending) return pending;

      const request = fetchFile(orgId, fileId)
        .then(({ downloadUrl, expiresAt }) => {
          const parsed = Date.parse(expiresAt);
          const expiresAtMs = Number.isFinite(parsed) ? parsed : now();
          entries.set(key, { downloadUrl, expiresAtMs });
          return downloadUrl;
        })
        .finally(() => {
          inflight.delete(key);
        });

      inflight.set(key, request);
      return request;
    },

    clear() {
      entries.clear();
      inflight.clear();
    },
  };
}
