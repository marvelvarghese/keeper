// Bytes ⇄ standard base64.
//
// A Yjs update, a state vector and an encoded document are `Uint8Array`s; the
// transport only carries JSON, so they cross the wire as standard base64
// (RFC 4648 §4, with padding). `btoa` / `atob` are on the global in every
// runtime the SDK supports (browsers, Node ≥ 20, Workers, Bun).

const CHUNK = 0x8000;

/** Encode bytes as standard base64. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  // In chunks: spreading a megabyte into one `fromCharCode` call overflows
  // the argument limit.
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Decode standard base64 to bytes.
 *
 * @throws TypeError when the input is not valid base64.
 */
export function base64ToBytes(value: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new TypeError("Keeper SDK: expected a base64 string");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
