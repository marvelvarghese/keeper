// Reading a zip without loading it (KR-4, design §3).
//
// The archive stays in R2. Its central directory is found from the end of the
// object and read once, by range; each entry is read later, by range, and
// inflated with fflate's streaming inflater under a hard output limit, so a
// zip bomb stops at the size its directory declared and a lying directory is
// an error, never an allocation.
//
// Nothing here touches a file system: an entry's name is only ever a key. It
// is still normalised (`normalizeEntryPath`), because names become titles and
// link targets, and `..` or an absolute path must not mean anything.

import { Inflate } from "fflate";

/** Reads `length` bytes at `offset` of the archive. */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

export interface ZipEntry {
  /** KR-5: the R2 key of the zip this entry is in, when it came from a part zip; absent = the upload. */
  archive?: string | null;
  /** The name as stored (decoded as UTF-8). */
  rawName: string;
  /** 0 stored, 8 deflate; anything else is refused when read. */
  method: number;
  flags: number;
  crc: number;
  csize: number;
  usize: number;
  /** Offset of the entry's local header. */
  offset: number;
  isDirectory: boolean;
}

export class ZipError extends Error {}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const EOCD_MIN = 22;
/** The EOCD record, plus the longest comment a zip may carry. */
const EOCD_SEARCH = EOCD_MIN + 0xffff;
/** A central directory larger than this is refused before it is read. */
export const CENTRAL_DIRECTORY_MAX_BYTES = 16 * 1024 * 1024;

function u16(b: Uint8Array, at: number): number {
  return b[at]! | (b[at + 1]! << 8);
}

function u32(b: Uint8Array, at: number): number {
  return (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
}

const UTF8 = new TextDecoder("utf-8");

/**
 * The entries of the archive of `size` bytes, from its central directory.
 * Refuses ZIP64 (an archive under the upload limit never needs it) and more
 * than `maxEntries` entries.
 */
export async function readCentralDirectory(read: RangeReader, size: number, maxEntries: number): Promise<ZipEntry[]> {
  if (size < EOCD_MIN) throw new ZipError("The file is not a zip archive");
  const tailLength = Math.min(size, EOCD_SEARCH);
  const tail = await read(size - tailLength, tailLength);
  let eocd = -1;
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (u32(tail, i) === EOCD_SIG && i + EOCD_MIN + u16(tail, i + 20) === tail.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("The file is not a zip archive");

  const disk = u16(tail, eocd + 4);
  const cdDisk = u16(tail, eocd + 6);
  const count = u16(tail, eocd + 10);
  const cdSize = u32(tail, eocd + 12);
  const cdOffset = u32(tail, eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipError("ZIP64 archives are not supported");
  }
  if (disk !== 0 || cdDisk !== 0) throw new ZipError("Split zip archives are not supported");
  if (count > maxEntries) throw new ZipError(`The zip has more than ${maxEntries} entries`);
  const eocdOffset = size - tailLength + eocd;
  if (cdOffset + cdSize > eocdOffset) throw new ZipError("The zip's directory is damaged");
  if (cdSize > CENTRAL_DIRECTORY_MAX_BYTES) throw new ZipError("The zip's directory is too large");

  const cd = cdSize === 0 ? new Uint8Array(0) : await read(cdOffset, cdSize);
  if (cd.length !== cdSize) throw new ZipError("The zip's directory is damaged");
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > cd.length || u32(cd, at) !== CEN_SIG) throw new ZipError("The zip's directory is damaged");
    const flags = u16(cd, at + 8);
    const method = u16(cd, at + 10);
    const crc = u32(cd, at + 16);
    const csize = u32(cd, at + 20);
    const usize = u32(cd, at + 24);
    const nameLength = u16(cd, at + 28);
    const extraLength = u16(cd, at + 30);
    const commentLength = u16(cd, at + 32);
    const offset = u32(cd, at + 42);
    const end = at + 46 + nameLength + extraLength + commentLength;
    if (end > cd.length) throw new ZipError("The zip's directory is damaged");
    if (csize === 0xffffffff || usize === 0xffffffff || offset === 0xffffffff) {
      throw new ZipError("ZIP64 archives are not supported");
    }
    if (offset + 30 + csize > cdOffset) throw new ZipError("The zip's directory is damaged");
    const rawName = UTF8.decode(cd.subarray(at + 46, at + 46 + nameLength));
    entries.push({
      rawName,
      method,
      flags,
      crc,
      csize,
      usize,
      offset,
      isDirectory: rawName.endsWith("/") || rawName.endsWith("\\"),
    });
    if (!compressedSizeIsSane(method, csize, usize)) throw new ZipError("The zip's directory is damaged");
    at = end;
  }

  // No two entries share bytes, and together they fit the archive: a
  // directory that points many entries at one region would multiply reads.
  const byOffset = [...entries].sort((a, b) => a.offset - b.offset);
  let compressedTotal = 0;
  for (let k = 0; k < byOffset.length; k++) {
    const entry = byOffset[k]!;
    compressedTotal += entry.csize;
    const next = byOffset[k + 1];
    if (next && entry.offset + 30 + entry.csize > next.offset) throw new ZipError("The zip's directory is damaged");
  }
  if (compressedTotal > cdOffset) throw new ZipError("The zip's directory is damaged");
  return entries;
}

/**
 * Whether a compressed size fits the size it inflates to: stored is the
 * same, and deflate never grows data by more than a few bytes a block.
 */
export function compressedSizeIsSane(method: number, csize: number, usize: number): boolean {
  if (method === 0) return csize === usize;
  if (method === 8) return csize <= usize + Math.floor(usize / 1000) + 64 * 1024;
  return true;
}

/**
 * The entry's bytes, inflated. Refuses encryption, any method but stored and
 * deflate, an entry declaring more than `maxBytes`, output past what it
 * declared, and a CRC that does not match.
 */
export async function readEntry(
  read: RangeReader,
  entry: Pick<ZipEntry, "method" | "flags" | "crc" | "csize" | "usize" | "offset">,
  maxBytes: number,
): Promise<Uint8Array> {
  if (entry.flags & 0x1) throw new ZipError("Encrypted entries are not supported");
  if (entry.method !== 0 && entry.method !== 8) throw new ZipError("Compression method not supported");
  if (entry.usize > maxBytes) throw new ZipError(`Larger than ${maxBytes} bytes`);
  if (!compressedSizeIsSane(entry.method, entry.csize, entry.usize)) throw new ZipError("The entry is damaged");

  const header = await read(entry.offset, 30);
  if (header.length !== 30 || u32(header, 0) !== LOC_SIG) throw new ZipError("The entry is damaged");
  const dataStart = entry.offset + 30 + u16(header, 26) + u16(header, 28);
  const compressed = entry.csize === 0 ? new Uint8Array(0) : await read(dataStart, entry.csize);
  if (compressed.length !== entry.csize) throw new ZipError("The entry is damaged");

  let out: Uint8Array;
  if (entry.method === 0) {
    out = compressed;
  } else {
    out = new Uint8Array(entry.usize);
    let written = 0;
    let overflow = false;
    const inflater = new Inflate((chunk) => {
      if (overflow) return;
      if (written + chunk.length > entry.usize) {
        overflow = true;
        return;
      }
      out.set(chunk, written);
      written += chunk.length;
    });
    try {
      // Fed in slices so an overflow stops the work, not just the copying.
      const SLICE = 4 * 1024;
      for (let i = 0; i < compressed.length && !overflow; i += SLICE) {
        const last = i + SLICE >= compressed.length;
        inflater.push(compressed.subarray(i, i + SLICE), last);
      }
      if (compressed.length === 0) inflater.push(new Uint8Array(0), true);
    } catch {
      throw new ZipError("The entry is damaged");
    }
    if (overflow) throw new ZipError("The entry inflates past its declared size");
    if (written !== entry.usize) throw new ZipError("The entry is damaged");
  }
  if (crc32(out) !== entry.crc) throw new ZipError("The entry is damaged (checksum)");
  return out;
}

let CRC_TABLE: Uint32Array | null = null;

export function crc32(bytes: Uint8Array): number {
  return crc32Final(crc32Update(CRC_INIT, bytes));
}

export const CRC_INIT = 0xffffffff;

export function crc32Final(crc: number): number {
  return (crc ^ 0xffffffff) >>> 0;
}

export function crc32Update(crc: number, bytes: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return crc >>> 0;
}

/**
 * A deflated stream, inflated with fflate fed 1 KB at a time: deflate expands
 * at most ~1032×, so no single push yields more than about 1 MB, and the
 * counting stream after it stops a bomb before memory does. (A platform
 * DecompressionStream inflates a whole input chunk into one buffer first.)
 */
function inflateSlowly(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let out: ReadableStreamDefaultController<Uint8Array> | null = null;
  const inflater = new Inflate((chunk) => {
    if (chunk.length > 0) out?.enqueue(chunk);
  });
  const PUSH = 1024;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        out = controller;
        try {
          const { done, value } = await reader.read();
          if (done) {
            inflater.push(new Uint8Array(0), true);
            controller.close();
            return;
          }
          for (let i = 0; i < value.length; i += PUSH) inflater.push(value.subarray(i, i + PUSH), false);
        } catch {
          controller.error(new ZipError("The entry is damaged"));
          await reader.cancel().catch(() => undefined);
        }
      },
      async cancel() {
        await reader.cancel().catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/** Where `extractEntry` reads and writes: the import's R2 store, by key. */
export interface ExtractStore {
  get(key: string, range: { offset: number; length: number }): Promise<{ body: ReadableStream<Uint8Array> } | null>;
  put(key: string, stream: ReadableStream<Uint8Array>, size: number, mime: string): Promise<void>;
  delete(keys: string[]): Promise<void>;
}

/**
 * KR-5: copy one entry (a nested part zip) out of the archive at `sourceKey`
 * into its own object at `destKey`, streaming: R2 → inflate → count and CRC →
 * R2, never more than a chunk in memory. Refuses what `readEntry` refuses.
 */
export async function extractEntry(
  store: ExtractStore,
  sourceKey: string,
  entry: Pick<ZipEntry, "method" | "flags" | "crc" | "csize" | "usize" | "offset">,
  destKey: string,
  maxBytes: number,
): Promise<void> {
  if (entry.flags & 0x1) throw new ZipError("Encrypted entries are not supported");
  if (entry.method !== 0 && entry.method !== 8) throw new ZipError("Compression method not supported");
  if (entry.usize > maxBytes) throw new ZipError(`Larger than ${maxBytes} bytes`);
  if (!compressedSizeIsSane(entry.method, entry.csize, entry.usize)) throw new ZipError("The entry is damaged");
  const headerObject = await store.get(sourceKey, { offset: entry.offset, length: 30 });
  if (!headerObject) throw new ZipError("The zip is gone");
  const header = new Uint8Array(await new Response(headerObject.body).arrayBuffer());
  if (header.length !== 30 || u32(header, 0) !== LOC_SIG) throw new ZipError("The entry is damaged");
  const dataStart = entry.offset + 30 + u16(header, 26) + u16(header, 28);
  const data = await store.get(sourceKey, { offset: dataStart, length: entry.csize });
  if (!data) throw new ZipError("The zip is gone");

  let written = 0;
  let crc = CRC_INIT;
  const check = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      written += chunk.byteLength;
      if (written > entry.usize) {
        controller.error(new ZipError("The entry inflates past its declared size"));
        return;
      }
      crc = crc32Update(crc, chunk);
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (written !== entry.usize) controller.error(new ZipError("The entry is damaged"));
      else if (crc32Final(crc) !== entry.crc) controller.error(new ZipError("The entry is damaged (checksum)"));
    },
  });
  const inflated = entry.method === 8 ? inflateSlowly(data.body) : data.body;
  try {
    await store.put(destKey, inflated.pipeThrough(check), entry.usize, "application/zip");
  } catch (err) {
    await store.delete([destKey]).catch(() => undefined);
    if (err instanceof ZipError) throw err;
    throw new ZipError("The entry is damaged");
  }
  if (written !== entry.usize) {
    await store.delete([destKey]).catch(() => undefined);
    throw new ZipError("The entry is damaged");
  }
}

/** Longest path kept; deeper or longer names are skipped. */
export const PATH_MAX = 1024;
export const DEPTH_MAX = 32;

/**
 * An entry name as a clean relative path (`a/b/c.md`), or null when it must
 * be skipped: absolute, a drive letter, `..` anywhere, a NUL or control
 * character, too long or too deep, or nothing left once `.` and empty
 * segments are dropped.
 */
export function normalizeEntryPath(raw: string): string | null {
  if (raw.length === 0 || raw.length > PATH_MAX) return null;
  if (/[\x00-\x1f\x7f]/.test(raw)) return null;
  const slashed = raw.replace(/\\/g, "/");
  if (slashed.startsWith("/") || /^[a-zA-Z]:/.test(slashed)) return null;
  const segments: string[] = [];
  for (const segment of slashed.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(segment);
  }
  if (segments.length === 0 || segments.length > DEPTH_MAX) return null;
  return segments.join("/");
}

/**
 * Resolve a relative link `href` (already percent-decoded, no fragment) from
 * the entry at `fromPath`. Null when it climbs out of the archive.
 */
export function resolveRelative(fromPath: string, href: string): string | null {
  if (href.startsWith("/")) return null;
  const base = fromPath.split("/").slice(0, -1);
  for (const segment of href.replace(/\\/g, "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (base.length === 0) return null;
      base.pop();
      continue;
    }
    base.push(segment);
  }
  return base.length > 0 ? base.join("/") : null;
}
