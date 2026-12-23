// Storage seam for audio chunks. Handlers and the transcription pass depend
// only on `AudioStore`, never on R2Bucket, so tests inject an in-memory one
// (`Env.AUDIO_STORE`), as pages-worker's tests do with `FILE_STORE`.
//
// A chunk is at most 4 MiB and is transcribed whole, so it is held in memory
// as bytes rather than streamed: the upload is counted as it arrives and the
// whole chunk is what Whisper takes.

import type { Env } from "../env.js";

export interface AudioObject {
  bytes: ArrayBuffer;
  contentType: string | null;
  /** KV-2: the chunk's activity as it was sent (meetings-activity.ts); null for a recording of one source. */
  activity: string | null;
}

export interface AudioStore {
  /** `activity` is kept beside the audio, as the object's metadata, and goes with it. */
  put(key: string, bytes: Uint8Array, contentType: string, activity?: string | null): Promise<void>;
  get(key: string): Promise<AudioObject | null>;
  delete(keys: string[]): Promise<void>;
}

export function createR2AudioStore(bucket: R2Bucket): AudioStore {
  return {
    async put(key, bytes, contentType, activity = null) {
      await bucket.put(key, bytes, {
        httpMetadata: { contentType },
        ...(activity !== null ? { customMetadata: { activity } } : {}),
      });
    },
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      return { bytes: await object.arrayBuffer(), contentType: object.httpMetadata?.contentType ?? null, activity: object.customMetadata?.activity ?? null };
    },
    async delete(keys) {
      if (keys.length > 0) await bucket.delete(keys);
    },
  };
}

export function resolveAudioStore(env: Env): AudioStore | null {
  if (env.AUDIO_STORE) return env.AUDIO_STORE;
  return env.AUDIO ? createR2AudioStore(env.AUDIO) : null;
}

/** `meetings/<org uuid>/<meeting uuid>/<seq>.<webm|ogg>` — never shown to a caller. */
export function audioKey(orgId: string, meetingId: string, seq: number, contentType: string): string {
  const extension = contentType === "audio/ogg" ? "ogg" : "webm";
  return `meetings/${orgId}/${meetingId}/${seq}.${extension}`;
}
