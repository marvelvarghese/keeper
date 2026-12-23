// What a WebP file says of itself in its first bytes: enough to know that it is
// one, a still one, and how large the picture is. The app's word is not taken.

export interface WebpSize {
  width: number;
  height: number;
}

const ANIMATED = 0x02;

function tag(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4));
}

/** The picture's size, or null: not a WebP file, cut short, or an animated one. */
export function readWebp(bytes: Uint8Array): WebpSize | null {
  if (bytes.byteLength < 30 || tag(bytes, 0) !== "RIFF" || tag(bytes, 8) !== "WEBP") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The length it gives is of what follows it: more than there is, and it is cut short.
  if (view.getUint32(4, true) + 8 > bytes.byteLength) return null;
  let size: WebpSize;
  switch (tag(bytes, 12)) {
    case "VP8 ":
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      size = { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
      break;
    case "VP8L": {
      if (bytes[20] !== 0x2f) return null;
      const bits = view.getUint32(21, true);
      size = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      break;
    }
    case "VP8X": {
      if ((bytes[20]! & ANIMATED) !== 0) return null;
      const uint24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
      size = { width: uint24(24) + 1, height: uint24(27) + 1 };
      break;
    }
    default:
      return null;
  }
  return size.width > 0 && size.height > 0 ? size : null;
}
