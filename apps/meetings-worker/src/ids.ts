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

export function parseOrgPublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "org");
}

export function orgPublicId(uuid: string): string {
  return `org_${uuidToHex(uuid)}`;
}

/** A meeting's public id: `mtg_<32 hex>`. */
export function meetingPublicId(uuid: string): string {
  return `mtg_${uuidToHex(uuid)}`;
}

// Strict: lower-case hex only, exactly 32 of it. Ids are minted lower-case,
// so anything else names no meeting and answers 404 without a query.
const MEETING_PUBLIC_ID_RE = /^mtg_[0-9a-f]{32}$/;

export function parseMeetingPublicId(publicId: string): Uuid | null {
  if (!MEETING_PUBLIC_ID_RE.test(publicId)) return null;
  return uuidFromPublicId(publicId, "mtg");
}

/** KG-27: a to-do's public id: `todo_<32 hex>`. */
export function todoPublicId(uuid: string): string {
  return `todo_${uuidToHex(uuid)}`;
}

const TODO_PUBLIC_ID_RE = /^todo_[0-9a-f]{32}$/;

export function parseTodoPublicId(publicId: string): Uuid | null {
  if (!TODO_PUBLIC_ID_RE.test(publicId)) return null;
  return uuidFromPublicId(publicId, "todo");
}

/** KW-3: a recording rule's public id: `rul_<32 hex>`. */
export function rulePublicId(uuid: string): string {
  return `rul_${uuidToHex(uuid)}`;
}

const RULE_PUBLIC_ID_RE = /^rul_[0-9a-f]{32}$/;

export function parseRulePublicId(publicId: string): Uuid | null {
  if (!RULE_PUBLIC_ID_RE.test(publicId)) return null;
  return uuidFromPublicId(publicId, "rul");
}

/** KY-1: a snapshot's public id: `snp_<32 hex>`. */
export function snapshotPublicId(uuid: string): string {
  return `snp_${uuidToHex(uuid)}`;
}

export function parseSnapshotPublicId(publicId: string): Uuid | null {
  return /^snp_[0-9a-f]{32}$/.test(publicId) ? uuidFromPublicId(publicId, "snp") : null;
}

/** An uploaded file's public id: `file_<32 hex>`. */
export function filePublicId(uuid: string): string {
  return `file_${uuidToHex(uuid)}`;
}

export function parseFilePublicId(publicId: string): Uuid | null {
  return /^file_[0-9a-f]{32}$/.test(publicId) ? uuidFromPublicId(publicId, "file") : null;
}

/** KH-1: a conversation's public id: `chat_<32 hex>`. */
export function chatPublicId(uuid: string): string {
  return `chat_${uuidToHex(uuid)}`;
}

const CHAT_PUBLIC_ID_RE = /^chat_[0-9a-f]{32}$/;

export function parseChatPublicId(publicId: string): Uuid | null {
  if (!CHAT_PUBLIC_ID_RE.test(publicId)) return null;
  return uuidFromPublicId(publicId, "chat");
}

/** KH-1: a chat message's public id: `msg_<32 hex>`. */
export function chatMessagePublicId(uuid: string): string {
  return `msg_${uuidToHex(uuid)}`;
}

export function parseChatMessagePublicId(publicId: string): Uuid | null {
  return /^msg_[0-9a-f]{32}$/.test(publicId) ? uuidFromPublicId(publicId, "msg") : null;
}

/** KH-5: a saved prompt's public id: `prm_<32 hex>`. */
export function chatPromptPublicId(uuid: string): string {
  return `prm_${uuidToHex(uuid)}`;
}

export function parseChatPromptPublicId(publicId: string): Uuid | null {
  return /^prm_[0-9a-f]{32}$/.test(publicId) ? uuidFromPublicId(publicId, "prm") : null;
}

/** An Enhance run's public id: `enh_<32 hex>`. */
export function enhanceRunPublicId(uuid: string): string {
  return `enh_${uuidToHex(uuid)}`;
}

/** KX-2: a follow-up draft's public id: `fup_<32 hex>`. */
export function followUpPublicId(uuid: string): string {
  return `fup_${uuidToHex(uuid)}`;
}

const FOLLOW_UP_PUBLIC_ID_RE = /^fup_[0-9a-f]{32}$/;

export function parseFollowUpPublicId(publicId: string): Uuid | null {
  if (!FOLLOW_UP_PUBLIC_ID_RE.test(publicId)) return null;
  return uuidFromPublicId(publicId, "fup");
}

/** A page's public id: `pg_<32 hex>`. */
export function pagePublicId(uuid: string): string {
  return `pg_${uuidToHex(uuid)}`;
}

export function parsePagePublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "pg");
}

/** KH-2: a teamspace is a project: `prj_<32 hex>`. */
export function teamspacePublicId(uuid: string): string {
  return `prj_${uuidToHex(uuid)}`;
}

export function parseTeamspacePublicId(publicId: string): Uuid | null {
  return uuidFromPublicId(publicId, "prj");
}

/** A workspace meeting template's public id: `tpl_<32 hex>` (KG-8). */
export function templatePublicId(uuid: string): string {
  return `tpl_${uuidToHex(uuid)}`;
}

const TEMPLATE_PUBLIC_ID_RE = /^tpl_[0-9a-f]{32}$/;

export function parseTemplatePublicId(publicId: string): Uuid | null {
  if (!TEMPLATE_PUBLIC_ID_RE.test(publicId)) return null;
  return uuidFromPublicId(publicId, "tpl");
}
