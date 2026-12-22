// Many WebM recordings as one (keeper-transcripts KV-8).
//
// Each chunk of a recording is a WebM file of its own: put end to end, a
// reader stops after the first. Here the Opus packets of every chunk are
// written into one file, each at its chunk's place in the recording. Nothing
// is decoded. The reader takes what the browsers' MediaRecorder and the
// desktop app write (one Opus track, no lacing) and refuses the rest.

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TIMESTAMP = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const CODEC_ID = 0x86;
const CODEC_PRIVATE = 0x63a2;
const MASTERS: ReadonlySet<number> = new Set([SEGMENT, CLUSTER, BLOCK_GROUP, TRACKS, TRACK_ENTRY]);

/** A cluster's blocks carry a signed 16-bit offset: well within it. */
const CLUSTER_MS = 5_000;

interface Packet {
  atMs: number;
  data: Uint8Array;
}

/** An EBML variable-length number at `at`: an id keeps its length bits, a size does not, and may be unknown (-1). */
function readVint(bytes: Uint8Array, at: number, id: boolean): { value: number; length: number } {
  const first = bytes[at];
  if (first === undefined || first === 0) throw new Error("Not a WebM file");
  const length = Math.clz32(first) - 23;
  if (at + length > bytes.length) throw new Error("A cut WebM file");
  let value = id ? first : first & ((1 << (8 - length)) - 1);
  let unknown = !id && value === (1 << (8 - length)) - 1;
  for (let i = 1; i < length; i++) {
    const byte = bytes[at + i]!;
    value = value * 256 + byte;
    unknown &&= byte === 0xff;
  }
  return { value: unknown ? -1 : value, length };
}

/** The Opus packets of one file, and its Opus header. */
export function readPackets(bytes: Uint8Array): { packets: Packet[]; header: Uint8Array } {
  const packets: Packet[] = [];
  let header: Uint8Array | null = null;
  let codec = "";
  let clusterMs = 0;

  // A recorder that streams leaves the size of the segment and its clusters
  // unknown: their elements are then read in line, to the end.
  let at = 0;
  while (at < bytes.length) {
    const id = readVint(bytes, at, true);
    at += id.length;
    const size = readVint(bytes, at, false);
    at += size.length;
    if (MASTERS.has(id.value)) continue;
    if (size.value < 0) throw new Error("A WebM element without a size");
    // The last element of a file cut short is left out.
    const end = at + size.value;
    if (end > bytes.length) break;
    const data = bytes.subarray(at, end);
    if (id.value === TIMESTAMP) clusterMs = data.reduce((value, byte) => value * 256 + byte, 0);
    else if (id.value === CODEC_ID) codec = String.fromCharCode(...data).replace(/\0+$/, "");
    else if (id.value === CODEC_PRIVATE) header = data;
    else if (id.value === SIMPLE_BLOCK || id.value === BLOCK) {
      const track = readVint(data, 0, false).length;
      if (data.length < track + 3) throw new Error("A cut WebM block");
      if ((data[track + 2]! & 0x06) !== 0) throw new Error("A laced WebM block");
      const offset = ((data[track]! << 24) | (data[track + 1]! << 16)) >> 16;
      packets.push({ atMs: clusterMs + offset, data: data.subarray(track + 3) });
    }
    at = end;
  }
  if (codec !== "A_OPUS" || !header) throw new Error("Not Opus in WebM");
  return { packets, header };
}

// ── Writing ──────────────────────────────────────────────────

type Bytes = Uint8Array<ArrayBuffer>;

function concat(parts: readonly Uint8Array[]): Bytes {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

function bigEndian(value: number, length: number): Bytes {
  const bytes = new Uint8Array(length);
  for (let i = length - 1, rest = value; i >= 0; i--, rest = Math.floor(rest / 256)) bytes[i] = rest % 256;
  return bytes;
}

function lengthOf(value: number): number {
  let length = 1;
  while (value >= 256 ** length) length += 1;
  return length;
}

function element(id: number, ...parts: Uint8Array[]): Bytes {
  const size = bigEndian(parts.reduce((total, part) => total + part.length, 0), 8);
  size[0] = 0x01;
  return concat([bigEndian(id, lengthOf(id)), size, ...parts]);
}

const uint = (id: number, value: number) => element(id, bigEndian(value, lengthOf(value)));
const text = (id: number, value: string) => element(id, new TextEncoder().encode(value));
function float(id: number, value: number): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return element(id, bytes);
}

function clusters(packets: readonly Packet[]): Bytes[] {
  const written: Bytes[] = [];
  let startMs = 0;
  let blocks: Uint8Array[] = [];
  const finish = () => {
    if (blocks.length > 0) written.push(element(CLUSTER, uint(TIMESTAMP, startMs), ...blocks));
    blocks = [];
  };
  for (const { atMs, data } of packets) {
    if (blocks.length === 0 || atMs - startMs >= CLUSTER_MS) {
      finish();
      startMs = atMs;
    }
    const offset = atMs - startMs;
    blocks.push(element(SIMPLE_BLOCK, new Uint8Array([0x81, offset >> 8, offset & 0xff, 0x80]), data));
  }
  finish();
  return written;
}

/**
 * The chunks as one WebM file, each beginning where the durations of those
 * before it end, as the transcript's own clock does. One chunk is read at a
 * time, so memory holds the recording and not much more.
 */
export async function joinWebm<T extends { durationMs: number }>(
  chunks: readonly T[],
  read: (chunk: T) => Promise<Uint8Array>,
): Promise<Blob> {
  const body: Bytes[] = [];
  let header: Uint8Array | null = null;
  let baseMs = 0;
  let lastMs = 0;
  for (const chunk of chunks) {
    const file = readPackets(await read(chunk));
    header ??= file.header.slice();
    // Time never runs back, should a chunk hold a little more than it says.
    const packets = file.packets.map(({ atMs, data }) => ({ atMs: (lastMs = Math.max(lastMs, baseMs + atMs)), data }));
    body.push(...clusters(packets));
    baseMs += chunk.durationMs;
  }
  if (!header || body.length === 0) throw new Error("No audio to join");

  const info = element(0x1549a966, uint(0x2ad7b1, 1_000_000), float(0x4489, baseMs), text(0x4d80, "keeper"), text(0x5741, "keeper"));
  const audio = element(0xe1, float(0xb5, 48_000), uint(0x9f, header[9] === 2 ? 2 : 1));
  const track = element(TRACK_ENTRY, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 2), text(CODEC_ID, "A_OPUS"), element(CODEC_PRIVATE, header), audio);
  const parts = [info, element(TRACKS, track), ...body];
  const size = bigEndian(parts.reduce((total, part) => total + part.length, 0), 8);
  size[0] = 0x01;
  const start = element(EBML, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), text(0x4282, "webm"), uint(0x4287, 4), uint(0x4285, 2));
  return new Blob([start, bigEndian(SEGMENT, 4), size, ...parts], { type: "audio/webm" });
}
