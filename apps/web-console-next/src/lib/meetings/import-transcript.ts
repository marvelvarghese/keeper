/**
 * A transcript made elsewhere (KV-7): its file read as text, and a title from
 * its name. What the text says is read by the server.
 * Pure TypeScript, no DOM: tested in tests/web-console-next.
 */

import { IMPORT_TRANSCRIPT_MAX_BYTES, MEETING_TITLE_MAX_LENGTH } from "@saas/contracts/meetings";

/** What the file picker offers. */
export const TRANSCRIPT_FILES = ".vtt,.srt,.txt,text/vtt,text/plain,application/x-subrip";

export function tooLargeToImport(bytes: number): boolean {
  return bytes > IMPORT_TRANSCRIPT_MAX_BYTES;
}

/** The bytes as text: UTF-16 when they are marked so, UTF-8, else the old Windows encoding many .srt files have. */
export function decodeTranscript(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** `Weekly_sync-notes.en.vtt` → `Weekly sync-notes.en` */
export function titleFromFile(name: string): string {
  return name.replace(/\.(vtt|srt|txt)$/i, "").replace(/[_\s]+/g, " ").trim().slice(0, MEETING_TITLE_MAX_LENGTH);
}
