import {
  PCM_WORKLET_NAME,
  PCM_WORKLET_SOURCE,
  PcmFramer,
  floatToInt16,
  frameSamples,
  int16ToLeBytes,
  leBytesToInt16,
} from "@web-console-next/lib/meetings/pcm";

// The live transcript's audio (KG-7): Float32 blocks at the context's rate in,
// 250 ms PCM16LE frames at 16 kHz out — in plain TypeScript and in the
// AudioWorklet's mirror of it.

function blocks(samples: Float32Array, size = 128): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < samples.length; i += size) out.push(samples.subarray(i, Math.min(samples.length, i + size)));
  return out;
}

function run(framer: PcmFramer, input: Float32Array, size = 128): Int16Array[] {
  return blocks(input, size).flatMap((b) => framer.push(b));
}

/** A deterministic pseudo-random signal in −1…1. */
function noise(n: number, seed = 7): Float32Array {
  const out = new Float32Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out[i] = (x / 2147483648) * 2 - 1;
  }
  return out;
}

describe("floatToInt16", () => {
  it("scales −1…1 to the 16-bit range and clamps beyond it", () => {
    expect(floatToInt16(0)).toBe(0);
    expect(floatToInt16(1)).toBe(32767);
    expect(floatToInt16(-1)).toBe(-32768);
    expect(floatToInt16(0.5)).toBe(16384);
    expect(floatToInt16(-0.5)).toBe(-16384);
    expect(floatToInt16(2)).toBe(32767);
    expect(floatToInt16(-3)).toBe(-32768);
    expect(floatToInt16(Number.NaN)).toBe(0);
  });
});

describe("int16ToLeBytes", () => {
  it("writes little-endian, whatever the platform", () => {
    const bytes = new Uint8Array(int16ToLeBytes(Int16Array.of(0x0102, -2)));
    expect([...bytes]).toEqual([0x02, 0x01, 0xfe, 0xff]);
  });

  it("round-trips", () => {
    const samples = Int16Array.of(0, 1, -1, 32767, -32768, 1234);
    expect([...leBytesToInt16(int16ToLeBytes(samples))]).toEqual([...samples]);
  });
});

describe("PcmFramer", () => {
  it("cuts 250 ms frames of 4000 samples at 16 kHz", () => {
    expect(frameSamples()).toBe(4000);
    const framer = new PcmFramer({ inputRate: 16_000 });
    expect(framer.frameLength).toBe(4000);
    const input = noise(16_000);
    const frames = run(framer, input);
    expect(frames).toHaveLength(4);
    // At 16 kHz nothing is resampled: the samples come through as they are.
    const flat = frames.flatMap((f) => [...f]);
    expect(flat).toEqual([...input].map(floatToInt16));
  });

  it("keeps the partial frame until it is full, and hands it over on flush", () => {
    const framer = new PcmFramer({ inputRate: 16_000 });
    expect(run(framer, noise(3_000))).toHaveLength(0);
    expect(run(framer, noise(1_500, 3))).toHaveLength(1);
    const rest = framer.flush();
    expect(rest?.length).toBe(500);
    expect(framer.flush()).toBeNull();
  });

  it("brings 48 kHz down to 16 kHz: every third sample, across block edges", () => {
    const framer = new PcmFramer({ inputRate: 48_000 });
    const input = new Float32Array(48_000);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin(i / 50) * 0.8;
    const frames = run(framer, input);
    // One second in, one second (four frames) out.
    expect(frames).toHaveLength(4);
    const flat = frames.flatMap((f) => [...f]);
    for (let j = 0; j < flat.length; j += 397) expect(flat[j]).toBe(floatToInt16(input[j * 3]!));
  });

  it("interpolates 44.1 kHz linearly: a ramp stays a ramp", () => {
    const framer = new PcmFramer({ inputRate: 44_100 });
    const n = 44_100;
    const input = new Float32Array(n);
    for (let i = 0; i < n; i++) input[i] = -0.9 + (1.8 * i) / n;
    // Blocks that do not divide the rate, to cross edges at odd positions.
    const frames = run(framer, input, 128);
    expect(frames).toHaveLength(4);
    const flat = frames.flatMap((f) => [...f]);
    const step = 44_100 / 16_000;
    for (let j = 0; j < flat.length; j += 101) {
      const expected = floatToInt16(-0.9 + (1.8 * (j * step)) / n);
      expect(Math.abs(flat[j]! - expected)).toBeLessThanOrEqual(2);
    }
    // About 16 000 samples per second of input, never more.
    const total = flat.length + (framer.flush()?.length ?? 0);
    expect(Math.abs(total - 16_000)).toBeLessThanOrEqual(1);
  });

  it("gives the same frames however the input is blocked", () => {
    const input = noise(30_000, 11);
    const a = run(new PcmFramer({ inputRate: 48_000 }), input, 128);
    const b = run(new PcmFramer({ inputRate: 48_000 }), input, 777);
    expect(a.map((f) => [...f])).toEqual(b.map((f) => [...f]));
  });
});

// --- The worklet mirrors PcmFramer ------------------------------------------------

interface FakePort {
  onmessage: ((event: { data: unknown }) => void) | null;
  posted: unknown[];
  postMessage(data: unknown, transfer?: unknown[]): void;
}

function loadWorklet(rate: number) {
  class FakeProcessor {
    port: FakePort = {
      onmessage: null,
      posted: [],
      postMessage(data: unknown) {
        this.posted.push(data);
      },
    };
  }
  const registered: Record<string, new (options?: unknown) => FakeProcessor & { process(inputs: Float32Array[][]): boolean }> = {};
  const register = (name: string, cls: (typeof registered)[string]) => {
    registered[name] = cls;
  };
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", PCM_WORKLET_SOURCE)(
    FakeProcessor,
    register,
    rate,
  );
  return registered;
}

describe("the AudioWorklet source", () => {
  it("registers its processor under the name capture.ts asks for", () => {
    expect(Object.keys(loadWorklet(16_000))).toEqual([PCM_WORKLET_NAME]);
  });

  it.each([16_000, 44_100, 48_000])("posts the same frames as PcmFramer at %i Hz", (rate) => {
    const Processor = loadWorklet(rate)[PCM_WORKLET_NAME]!;
    const proc = new Processor({ processorOptions: { frameMs: 250 } });
    const framer = new PcmFramer({ inputRate: rate });
    const input = noise(rate * 2 + 333, rate);
    const expected: number[][] = [];
    for (const block of blocks(input)) {
      expect(proc.process([[block]])).toBe(true);
      for (const f of framer.push(block)) expected.push([...f]);
    }
    const posted = proc.port.posted.map((b) => [...leBytesToInt16(b as ArrayBuffer)]);
    expect(posted).toHaveLength(8);
    expect(posted).toEqual(expected);

    // A flush posts the partial frame, as PcmFramer.flush returns it.
    proc.port.onmessage?.({ data: { type: "flush" } });
    const rest = framer.flush();
    expect(rest).not.toBeNull();
    expect([...leBytesToInt16(proc.port.posted.at(-1) as ArrayBuffer)]).toEqual([...rest!]);
  });

  it("keeps running on a block with no input", () => {
    const Processor = loadWorklet(16_000)[PCM_WORKLET_NAME]!;
    const proc = new Processor({});
    expect(proc.process([[]])).toBe(true);
    expect(proc.process([])).toBe(true);
    expect(proc.port.posted).toHaveLength(0);
  });
});
