/**
 * The link a member gives the people they record (KW-2), kept for the tab: the
 * server tells a token once, and a reload while recording needs it again.
 * Dependency-free, no DOM.
 */

interface StoreLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const KEY = "keeper:participant-link:";
const TOKEN = /^[0-9A-Za-z]{22}$/;

function session(): StoreLike | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function keptParticipantToken(meetingId: string, store: StoreLike | null = session()): string | null {
  try {
    const token = store?.getItem(KEY + meetingId) ?? null;
    return token && TOKEN.test(token) ? token : null;
  } catch {
    return null;
  }
}

export function keepParticipantToken(meetingId: string, token: string, store: StoreLike | null = session()): void {
  try {
    store?.setItem(KEY + meetingId, token);
  } catch {
    // Not kept: a reload asks for another, and both work.
  }
}
