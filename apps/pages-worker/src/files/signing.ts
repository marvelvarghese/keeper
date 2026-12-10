// HMAC-SHA256 URL signing for file downloads.
//
// Message format: `<filePublicId>|<orgPublicId>|<exp>`
// Signature format: base64url (unpadded) of the 32-byte HMAC-SHA256 digest.

const encoder = new TextEncoder();

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function signingPayload(filePublicId: string, orgPublicId: string, exp: number): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(`${filePublicId}|${orgPublicId}|${exp}`);
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

export async function signFileUrl(
  secret: string,
  filePublicId: string,
  orgPublicId: string,
  exp: number,
): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, signingPayload(filePublicId, orgPublicId, exp));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function verifyFileUrlSignature(
  secret: string,
  filePublicId: string,
  orgPublicId: string,
  exp: number,
  sig: string,
): Promise<boolean> {
  const sigBytes = base64UrlToBytes(sig);
  if (!sigBytes || sigBytes.byteLength !== 32) return false;
  const key = await importHmacKey(secret);
  return crypto.subtle.verify("HMAC", key, sigBytes, signingPayload(filePublicId, orgPublicId, exp));
}
