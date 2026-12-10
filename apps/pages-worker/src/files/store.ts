// Storage seam for uploaded files. Handlers depend only on `FileStore`, never
// directly on R2Bucket, so the backing store can be swapped or mocked in tests.

export interface FileStoreRange {
  offset: number;
  length: number;
}

export interface FileStoreObject {
  body: ReadableStream<Uint8Array>;
  size: number;
  etag?: string | undefined;
  contentType?: string | undefined;
}

export interface FileStore {
  put(key: string, stream: ReadableStream<Uint8Array>, size: number, mime: string): Promise<void>;
  get(key: string, range?: FileStoreRange): Promise<FileStoreObject | null>;
  delete(keys: string[]): Promise<void>;
}

const R2_DELETE_BATCH_SIZE = 1000;

/**
 * R2-backed FileStore. Uses Cloudflare's `FixedLengthStream` when available so
 * `R2Bucket.put` streams bytes without buffering up to 50 MiB in worker memory.
 */
export function createR2FileStore(bucket: R2Bucket): FileStore {
  return {
    async put(key, stream, size, mime) {
      if (size === 0) {
        // Drain the stream so upstream length validation still runs.
        const reader = stream.getReader();
        try {
          while (true) {
            const { done } = await reader.read();
            if (done) break;
          }
        } finally {
          reader.releaseLock();
        }
        await bucket.put(key, new Uint8Array(0), {
          httpMetadata: { contentType: mime },
        });
        return;
      }

      if (typeof FixedLengthStream === "function") {
        const fixed = new FixedLengthStream(size);
        const pipePromise = stream.pipeTo(fixed.writable);
        const putPromise = bucket.put(key, fixed.readable, {
          httpMetadata: { contentType: mime },
        });
        const [pipeResult, putResult] = await Promise.allSettled([pipePromise, putPromise]);
        if (pipeResult.status === "rejected") {
          await bucket.delete(key).catch(() => undefined);
          throw pipeResult.reason;
        }
        if (putResult.status === "rejected") {
          throw putResult.reason;
        }
        return;
      }

      // Fallback when FixedLengthStream is unavailable (e.g. non-workerd test harness).
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            total += value.byteLength;
          }
        }
      } finally {
        reader.releaseLock();
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      await bucket.put(key, merged, {
        httpMetadata: { contentType: mime },
      });
    },

    async get(key, range) {
      const obj = await bucket.get(
        key,
        range ? { range: { offset: range.offset, length: range.length } } : undefined,
      );
      if (!obj || !obj.body) return null;
      return {
        body: obj.body,
        size: obj.size,
        etag: obj.httpEtag,
        contentType: obj.httpMetadata?.contentType,
      };
    },

    async delete(keys) {
      for (let i = 0; i < keys.length; i += R2_DELETE_BATCH_SIZE) {
        const batch = keys.slice(i, i + R2_DELETE_BATCH_SIZE);
        if (batch.length > 0) {
          await bucket.delete(batch);
        }
      }
    },
  };
}
