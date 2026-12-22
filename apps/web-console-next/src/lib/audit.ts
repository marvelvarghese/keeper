/**
 * KT-5: Settings → Audit log. Who an entry names, what it says and links to,
 * the filters, and the CSV. Plain functions, so the DOM-less suite tests them.
 */

import type { AuditKind, PublicAuditEntry } from "@saas/contracts/events";
import type { AuditEntryFilters } from "@saas/sdk";
import { pagePath } from "./routes";

export const AUDIT_KIND_LABELS: Record<AuditKind, string> = {
  pages: "Pages",
  sharing: "Sharing",
  members: "Members",
  teamspaces: "Teamspaces",
  security: "Security",
};

/** Names of actors that are not people, by actor id: agent connections (`agc_…`) and API keys (`sp_…`). */
export type ActorNames = ReadonlyMap<string, string>;

export function actorNames(
  agents: ReadonlyArray<{ id: string; name: string }> | undefined,
  keys: ReadonlyArray<{ label: string; servicePrincipal: { subjectId: string } }> | undefined,
): ActorNames {
  const names = new Map<string, string>();
  for (const a of agents ?? []) names.set(a.id, a.name);
  for (const k of keys ?? []) names.set(k.servicePrincipal.subjectId, k.label);
  return names;
}

export interface Person {
  id: string;
  name: string;
}

/** `seen` with the named people of these entries: a guest or someone who left is in no list of members. The same array when there is nobody new. */
export function addSeen(seen: readonly Person[], entries: ReadonlyArray<PublicAuditEntry>): readonly Person[] {
  const ids = new Set(seen.map((p) => p.id));
  const fresh: Person[] = [];
  for (const e of entries) {
    const name = e.actorType === "user" ? e.actorName?.trim() : null;
    if (!name || ids.has(e.actorId)) continue;
    ids.add(e.actorId);
    fresh.push({ id: e.actorId, name });
  }
  return fresh.length > 0 ? [...seen, ...fresh] : seen;
}

/** Who did it, as the line names them. */
export function actorLabel(entry: Pick<PublicAuditEntry, "actorId" | "actorName"> & { actorType: string; category?: string }, names: ActorNames): string {
  const known = names.get(entry.actorId);
  if (known) return known;
  if (entry.category === "support") return "Keeper support";
  if (entry.actorId === "scim" || entry.actorId.startsWith("scim:")) return "SCIM";
  switch (entry.actorType) {
    case "user":
      return entry.actorName?.trim() || "Someone who left";
    case "agent":
      return "An agent";
    case "service_principal":
      return "An API key";
    default:
      return "Automation";
  }
}

export interface AuditText {
  before: string;
  /** The page's name where the description has it, else "Open page"; null when the entry is not about a page. */
  link: { text: string; href: string } | null;
  after: string;
}

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;

/** "Shared Plan" as it reads after who did it: "shared Plan". Left alone when it starts with a name. */
function afterName(text: string, name: string): string {
  return /^[A-Z][a-z]/.test(text) && !(name && text.startsWith(name)) ? text[0]!.toLowerCase() + text.slice(1) : text;
}

/** The description, with the page it is about as a link. A purged page is gone, so it has none. */
export function auditText(entry: Pick<PublicAuditEntry, "description" | "eventType" | "subject" | "payload">, slug: string): AuditText {
  const text = afterName(entry.description.trim() || entry.eventType, entry.subject.name ?? "");
  const id = entry.payload.pageId;
  if (entry.subject.kind !== "page" || entry.eventType === "page.purged" || typeof id !== "string" || !PAGE_ID_RE.test(id)) return { before: text, link: null, after: "" };
  const href = pagePath(slug, id);
  const name = entry.subject.name ?? "";
  // The last place it is written: "Shared Shared notes".
  const at = name ? text.lastIndexOf(name) : -1;
  // A page nobody named here (a closed teamspace's): the words stay, the link follows.
  if (at < 0 || text.startsWith(`${name}:`)) return { before: `${text} `, link: { text: "Open page", href }, after: "" };
  return { before: text.slice(0, at), link: { text: name, href }, after: text.slice(at + name.length) };
}

// ── Filters ──────────────────────────────────────────────────

export interface AuditFilterState {
  /** An actor id, or null for everyone. */
  person: string | null;
  kind: AuditKind | null;
  /** `YYYY-MM-DD`, in the reader's own time; "" for open. */
  from: string;
  to: string;
}

export const NO_AUDIT_FILTERS: AuditFilterState = { person: null, kind: null, from: "", to: "" };

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayStart(day: string, plusDays = 0): Date | null {
  const m = DAY_RE.exec(day);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plusDays);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The filters as the API takes them: whole days, both ends included. */
export function auditQuery(f: AuditFilterState): AuditEntryFilters {
  const from = dayStart(f.from);
  const next = dayStart(f.to, 1);
  return {
    ...(f.person ? { actorId: f.person } : {}),
    ...(f.kind ? { kind: f.kind } : {}),
    ...(from ? { from: from.toISOString() } : {}),
    ...(next ? { to: new Date(next.getTime() - 1).toISOString() } : {}),
  };
}

export function hasFilters(f: AuditFilterState): boolean {
  return f.person !== null || f.kind !== null || f.from !== "" || f.to !== "";
}

// ── Export ───────────────────────────────────────────────────

export const AUDIT_EXPORT_MAX = 50_000;

export interface AuditPage {
  entries: ReadonlyArray<PublicAuditEntry>;
  cursor: string | null;
}

/**
 * Every entry for the filters, newest first, up to `max`. The API allows
 * fewer calls a minute than a full export makes, so a "too many" waits the
 * time it names and carries on from the same page.
 */
export async function collectAudit(
  page: (cursor: string | null) => Promise<AuditPage>,
  opts: { max?: number; wait?: (seconds: number) => Promise<void>; onProgress?: (count: number) => void; stopped?: () => boolean } = {},
): Promise<{ entries: PublicAuditEntry[]; more: boolean }> {
  const max = opts.max ?? AUDIT_EXPORT_MAX;
  const wait = opts.wait ?? ((seconds) => new Promise((done) => setTimeout(done, seconds * 1000)));
  const entries: PublicAuditEntry[] = [];
  let cursor: string | null = null;
  let waits = 0;
  while (!opts.stopped?.()) {
    let got: AuditPage;
    try {
      got = await page(cursor);
      waits = 0;
    } catch (err) {
      const e = err as { status?: number; retryAfterSeconds?: number | null };
      if (e.status !== 429 || ++waits > 5) throw err;
      await wait(Math.min(120, Math.max(1, e.retryAfterSeconds ?? 30)));
      continue;
    }
    entries.push(...got.entries.slice(0, max - entries.length));
    opts.onProgress?.(entries.length);
    if (!got.cursor || got.cursor === cursor) return { entries, more: false };
    if (entries.length >= max) return { entries, more: true };
    cursor = got.cursor;
  }
  return { entries, more: true };
}

/** A CSV cell, always quoted: a spreadsheet may split at semicolons. One it would run as a formula starts with an apostrophe. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function auditCsv(entries: ReadonlyArray<PublicAuditEntry>, names: ActorNames): string {
  const rows = entries.map((e) => [
    e.occurredAt,
    actorLabel(e, names),
    e.actorId,
    e.eventType,
    e.description,
    e.subject.kind,
    e.subject.name ?? "",
    typeof e.payload.pageId === "string" && e.subject.kind === "page" ? e.payload.pageId : e.subject.id,
    e.requestId,
  ]);
  const header = ["Time", "Actor", "Actor ID", "Event", "Description", "Subject type", "Subject", "Subject ID", "Request ID"];
  // The mark at the start makes Excel read it as UTF-8.
  return `\uFEFF${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}
