// 24-hour idempotency replay store for MCP write tools backed by MCP_KV.
//
// Keys follow keeper-mcp design §6: `idem:<connectionId>:<key>`.
// Note: Workers KV is eventually consistent; concurrent duplicate calls within
// the propagation window are not mutually excluded by a lock.

import type { Env } from "./env.js";

const IDEMPOTENCY_TTL_SECONDS = 86_400; // 24 hours
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,128}$/;

interface CachedWriteResult {
  tool: string;
  argsHash: string;
  text: string;
}

export class IdempotencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdempotencyError";
  }
}

export function validateIdempotencyKey(key: string): void {
  if (!IDEMPOTENCY_KEY_RE.test(key)) {
    throw new IdempotencyError(
      "idempotencyKey must be 1–128 printable ASCII characters with no whitespace.",
    );
  }
}

export function idempotencyKvKey(connectionId: string, key: string): string {
  return `idem:${connectionId}:${key}`;
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(",")}}`;
}

async function hashArgs(args: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalize(args));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function runIdempotentWrite(
  env: Env,
  connectionId: string,
  toolName: string,
  idempotencyKey: string,
  args: unknown,
  execute: () => Promise<string>,
): Promise<string> {
  validateIdempotencyKey(idempotencyKey);

  const kv = env.MCP_KV;
  if (!kv && (env.ENVIRONMENT === "stage" || env.ENVIRONMENT === "prod")) {
    throw new IdempotencyError("Idempotency store is unavailable; refusing write.");
  }

  const kvKey = idempotencyKvKey(connectionId, idempotencyKey);
  const argsHash = await hashArgs(args);

  if (kv) {
    const raw = await kv.get(kvKey);
    if (raw !== null) {
      let parsed: CachedWriteResult | null = null;
      try {
        parsed = JSON.parse(raw) as CachedWriteResult;
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed.tool === "string" && typeof parsed.text === "string") {
        if (parsed.tool !== toolName) {
          throw new IdempotencyError(
            `idempotencyKey was already used for "${parsed.tool}"; use a new key for "${toolName}".`,
          );
        }
        if (typeof parsed.argsHash === "string" && parsed.argsHash !== argsHash) {
          throw new IdempotencyError(
            `idempotencyKey was already used for "${toolName}" with different arguments; use a new key.`,
          );
        }
        return parsed.text;
      }
    }
  }

  const text = await execute();

  if (kv) {
    const record: CachedWriteResult = { tool: toolName, argsHash, text };
    await kv.put(kvKey, JSON.stringify(record), {
      expirationTtl: IDEMPOTENCY_TTL_SECONDS,
    });
  }

  return text;
}
