// Names from the meeting app (keeper-transcripts KV-9, design §6): who a call
// showed as speaking, and when. The browser extension reads them from the
// member's own Google Meet page, only while the app records and asks for
// them; the app sends them beside each chunk, and the server names the call's
// lines (`them`) by time. Display names and times, and nothing else.
//
//   Meet page ── extension ── app page ── x-meeting-names ── meetings-worker

/** Someone was shown speaking, in milliseconds of the clock the message says. */
export interface SpokenName {
  name: string;
  fromMs: number;
  toMs: number;
}

// ── Between the app's page and the extension ─────────────────
// `window.postMessage` to the page's own origin. The app asks once a second
// while it records a call; an app that stops asking stops the reading.

/**
 * meet: a call is read. none: no call is open. several: more than one is, so
 * none is read. lost: a call is open and its page can no longer be read.
 */
export const MEET_NAMES_STATES = ["meet", "none", "several", "lost"] as const;
export type MeetNamesState = (typeof MEET_NAMES_STATES)[number];

/** What was heard since the last ask, in milliseconds since 1970. */
export interface MeetNames {
  state: MeetNamesState;
  spoken: SpokenName[];
}

export const MEET_NAMES_ASK = "keeper-meet-names-ask";
export const MEET_NAMES_ANSWER = "keeper-meet-names";
/** How often the app asks; the extension stops reading when it has not been asked for MEET_NAMES_LEASE_MS. */
export const MEET_NAMES_ASK_MS = 1_000;
export const MEET_NAMES_LEASE_MS = 5_000;

export function isMeetNames(raw: unknown): raw is MeetNames {
  const value = raw as Partial<MeetNames> | null;
  return typeof value === "object" && value !== null && (MEET_NAMES_STATES as readonly unknown[]).includes(value.state) && Array.isArray(value.spoken) && value.spoken.every(isSpokenName);
}

function isSpokenName(raw: unknown): raw is SpokenName {
  const value = raw as Partial<SpokenName> | null;
  return typeof value === "object" && value !== null && typeof value.name === "string" && Number.isFinite(value.fromMs) && Number.isFinite(value.toMs);
}

// ── Beside a chunk ───────────────────────────────────────────

/**
 * On `PUT …/audio/{seq}`: percent-encoded `[[name, from, to, from, to…]…]`, in
 * milliseconds from the start of the chunk. A name heard late may belong to
 * the chunk before: its times are then negative. A header, not the address:
 * addresses are logged. What cannot be read costs the names, not the chunk.
 */
export const MEETING_NAMES_HEADER = "x-meeting-names";
/** The longest header accepted. */
export const MEETING_NAMES_MAX_LENGTH = 4_000;
export const SPOKEN_NAME_MAX_LENGTH = 80;
const MAX_NAMES = 40;
/** How far outside its chunk a time may lie. */
const MARGIN_MS = 60_000;

export function encodeSpokenNames(spoken: readonly SpokenName[]): string {
  const byName = new Map<string, number[]>();
  let out = "";
  for (const { name, fromMs, toMs } of spoken) {
    byName.set(name, [...(byName.get(name) ?? []), Math.round(fromMs), Math.round(toMs)]);
    const next = encodeURIComponent(JSON.stringify([...byName].map(([who, times]) => [who, ...times])));
    // What does not fit is not sent: those lines stay Them.
    if (next.length > MEETING_NAMES_MAX_LENGTH) break;
    out = next;
  }
  return out;
}

export function parseSpokenNames(raw: string, durationMs: number): SpokenName[] | null {
  if (raw.length === 0 || raw.length > MEETING_NAMES_MAX_LENGTH) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeURIComponent(raw));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_NAMES) return null;
  const spoken: SpokenName[] = [];
  for (const entry of parsed as unknown[]) {
    if (!Array.isArray(entry) || entry.length % 2 !== 1 || typeof entry[0] !== "string" || !entry.slice(1).every(Number.isSafeInteger)) return null;
    const name = cleanName(entry[0]);
    if (name === "") continue;
    for (let i = 1; i < entry.length; i += 2) {
      const fromMs = Math.max(-MARGIN_MS, entry[i] as number);
      const toMs = Math.min(durationMs + MARGIN_MS, entry[i + 1] as number);
      if (toMs > fromMs) spoken.push({ name, fromMs, toMs });
    }
  }
  return spoken;
}

/** One line, no controls or direction marks, at most SPOKEN_NAME_MAX_LENGTH. */
export function cleanName(raw: string): string {
  const line = raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[^\P{Cf}\u200c\u200d]/gu, "").replace(/\s+/g, " ").trim();
  return [...line].slice(0, SPOKEN_NAME_MAX_LENGTH).join("").trim();
}

// ── Whose line it is ─────────────────────────────────────────

/** A name needs this share of the named time under a line… */
const NAME_SHARE = 0.7;
/** …and must be shown for this share of the line, or this long. */
const NAME_MIN_SHARE = 0.3;
const NAME_MIN_MS = 1_000;

/** Who was shown speaking for most of `[fromMs, toMs)`, or null when that is not clear. */
export function nameOfLine(spoken: readonly SpokenName[], fromMs: number, toMs: number): string | null {
  const heard = new Map<string, number>();
  let total = 0;
  for (const interval of spoken) {
    const overlap = Math.min(toMs, interval.toMs) - Math.max(fromMs, interval.fromMs);
    if (overlap <= 0) continue;
    heard.set(interval.name, (heard.get(interval.name) ?? 0) + overlap);
    total += overlap;
  }
  if (total < Math.min(NAME_MIN_MS, (toMs - fromMs) * NAME_MIN_SHARE) || total === 0) return null;
  for (const [name, ms] of heard) if (ms >= total * NAME_SHARE) return name;
  return null;
}
