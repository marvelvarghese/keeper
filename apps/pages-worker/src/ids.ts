import { uuidFromPublicId, uuidToHex, type Uuid } from "@saas/db/ids";

export function generateRequestId(): string {
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  let hex = "";
  for (let i = 0; i < buf.length; i++) {
    hex += buf[i]!.toString(16).padStart(2, "0");
  }
  return `req_${hex}`;
}

export function orgPublicId(uuid: string): string {
  return `org_${uuidToHex(uuid)}`;
}

export function parseOrgPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "org");
}

/** A page's public id: `pg_<32 hex>`. */
export function pagePublicId(uuid: string): string {
  return `pg_${uuidToHex(uuid)}`;
}

export function parsePagePublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "pg");
}

/** KT-2: a teamspace is a project: `prj_<32 hex>`. */
export function teamspacePublicId(uuid: string): string {
  return `prj_${uuidToHex(uuid)}`;
}

export function parseTeamspacePublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "prj");
}

/** A page version's public id: `ver_<32 hex>`. */
export function versionPublicId(uuid: string): string {
  return `ver_${uuidToHex(uuid)}`;
}

export function parseVersionPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "ver");
}

/** An uploaded file's public id: `file_<32 hex>`. */
export function filePublicId(uuid: string): string {
  return `file_${uuidToHex(uuid)}`;
}

export function parseFilePublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "file");
}

/** An agent connection's public id: `agc_<32 hex>`. */
export function agentConnectionPublicId(uuid: string): string {
  return `agc_${uuidToHex(uuid)}`;
}

export function parseAgentConnectionPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "agc");
}

/** A comment's public id: `cmt_<32 hex>` (KC-6). */
export function commentPublicId(uuid: string): string {
  return `cmt_${uuidToHex(uuid)}`;
}

export function parseCommentPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "cmt");
}

/** KD-2: a database property's public id, `prop_<32 hex>`. */
export function propertyPublicId(uuid: string): string {
  return `prop_${uuidToHex(uuid)}`;
}

export function parsePropertyPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "prop");
}

/** KD-2: a database view's public id, `view_<32 hex>`. */
export function viewPublicId(uuid: string): string {
  return `view_${uuidToHex(uuid)}`;
}

export function parseViewPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "view");
}

/** KD-2: a select or status option's id, `opt_<32 hex>`; options live in a property's config. */
export function newOptionId(): string {
  return `opt_${crypto.randomUUID().replace(/-/g, "")}`;
}

/** A synced block's public id: `syn_<32 hex>` (KB-4). */
export function syncedPublicId(uuid: string): string {
  return `syn_${uuidToHex(uuid)}`;
}

export function parseSyncedPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "syn");
}

/** A page grant's public id: `grt_<32 hex>` (KS-7). */
export function grantPublicId(uuid: string): string {
  return `grt_${uuidToHex(uuid)}`;
}

export function parseGrantPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "grt");
}

/** KR-4: an import job's public id, `imp_<32 hex>`. */
export function parseImportJobPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "imp");
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** 22 base62 characters: 62^22 > 2^128, so a 128-bit value always fits. */
export const PUBLIC_SLUG_LENGTH = 22;
export const PUBLIC_SLUG_RE = /^[0-9A-Za-z]{22}$/;

/** KS-9: a public link's slug, 22 base62 characters from 128 random bits. */
export function newPublicSlug(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  for (let i = 0; i < PUBLIC_SLUG_LENGTH; i += 1) {
    out = BASE62[Number(n % 62n)]! + out;
    n /= 62n;
  }
  return out;
}
