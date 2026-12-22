import { decodeTranscript, titleFromFile, tooLargeToImport } from "@web-console-next/lib/meetings/import-transcript";

// KV-7: a transcript's file, read on the device.

describe("decodeTranscript", () => {
  it("reads UTF-8, UTF-16 and the old Windows encoding", () => {
    expect(decodeTranscript(new TextEncoder().encode("José: ¿Sí?"))).toBe("José: ¿Sí?");
    expect(decodeTranscript(new Uint8Array([0xff, 0xfe, 0x48, 0, 0xe9, 0]))).toBe("Hé");
    expect(decodeTranscript(new Uint8Array([0xfe, 0xff, 0, 0x48, 0, 0xe9]))).toBe("Hé");
    expect(decodeTranscript(new Uint8Array([0x4a, 0x6f, 0x73, 0xe9]))).toBe("José");
  });
});

describe("titleFromFile", () => {
  it("is the file's name without its ending", () => {
    expect(titleFromFile("Weekly_sync  notes.VTT")).toBe("Weekly sync notes");
    expect(titleFromFile("v1.2 call.srt")).toBe("v1.2 call");
  });
});

it("2 MB is allowed, one byte more is not", () => {
  expect(tooLargeToImport(2 * 1024 * 1024)).toBe(false);
  expect(tooLargeToImport(2 * 1024 * 1024 + 1)).toBe(true);
});
