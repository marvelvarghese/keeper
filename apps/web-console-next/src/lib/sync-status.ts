/**
 * What the top bar's sync indicator shows (keeper-offline KN-2, design §4).
 *
 *   offline   the browser says it is offline, or the last request of an open
 *             document failed without an answer
 *   sending   changes are waiting for the server's acknowledgement
 *   idle      everything is on the server: the indicator shows nothing
 *
 * Its inputs: the browser's online state, each open document's state
 * (doc-sync's `onSyncState`), the pages left with unsent changes on this
 * device (local-doc's `UnsentRegistry`), and (KN-3) the outbox's waiting
 * tree changes: the pages they touch count as waiting, and a network failure
 * of the outbox shows offline like a document's. Plain TypeScript: a store
 * with `subscribe`/`getSnapshot` for React's `useSyncExternalStore`, tested
 * without a DOM.
 */

export interface DocSourceState {
  /** Updates not yet acknowledged. */
  pending: number;
  /** The last request failed for want of a network. */
  networkError: boolean;
}

export type SyncIndicator =
  | { state: "idle" }
  | { state: "sending"; pages: number }
  | { state: "offline"; pages: number };

export interface SyncInputs {
  online: boolean;
  docs: ReadonlyMap<string, DocSourceState>;
  /** Page ids with changes kept on this device and not yet sent. */
  unsent: ReadonlySet<string>;
  /** The outbox (KN-3): the pages its waiting ops touch, and whether its last try found no network. */
  outbox?: OutboxSourceState;
}

export interface OutboxSourceState {
  pageIds: readonly string[];
  networkError: boolean;
}

/** The indicator for a set of inputs. `pages` counts pages with changes waiting. */
export function deriveIndicator({ online, docs, unsent, outbox }: SyncInputs): SyncIndicator {
  const waiting = new Set(unsent);
  let networkError = outbox?.networkError ?? false;
  for (const pageId of outbox?.pageIds ?? []) waiting.add(pageId);
  for (const [pageId, s] of docs) {
    if (s.pending > 0) waiting.add(pageId);
    if (s.networkError) networkError = true;
  }
  if (!online || networkError) return { state: "offline", pages: waiting.size };
  if (waiting.size > 0) return { state: "sending", pages: waiting.size };
  return { state: "idle" };
}

/** The indicator's one line, for its tooltip and screen readers. */
export function indicatorLabel(indicator: SyncIndicator): string {
  if (indicator.state === "idle") return "";
  const n = indicator.pages;
  const waiting = n === 0 ? "" : n === 1 ? " Changes to 1 page are waiting to be sent." : ` Changes to ${n} pages are waiting to be sent.`;
  return indicator.state === "offline" ? `Offline.${waiting || " Changes are kept on this device."}` : `Sending…${waiting}`;
}

function sameIndicator(a: SyncIndicator, b: SyncIndicator): boolean {
  if (a.state !== b.state) return false;
  if (a.state === "idle" || b.state === "idle") return true;
  return a.pages === b.pages;
}

export class SyncStatusStore {
  private online: boolean;
  private readonly docs = new Map<string, DocSourceState>();
  private unsent = new Set<string>();
  private outbox: OutboxSourceState = { pageIds: [], networkError: false };
  private snapshot: SyncIndicator;
  private readonly listeners = new Set<() => void>();

  constructor(online = true) {
    this.online = online;
    this.snapshot = deriveIndicator(this.inputs());
  }

  setOnline(online: boolean): void {
    if (this.online === online) return;
    this.online = online;
    this.update();
  }

  /** An open document's state (doc-sync's `onSyncState`). */
  setDoc(pageId: string, state: DocSourceState): void {
    this.docs.set(pageId, { pending: state.pending, networkError: state.networkError });
    this.update();
  }

  /** The document was closed. */
  removeDoc(pageId: string): void {
    if (this.docs.delete(pageId)) this.update();
  }

  /** Whether an editor has the page open (its doc-sync sends its changes). */
  hasDoc(pageId: string): boolean {
    return this.docs.has(pageId);
  }

  /** Every page open in an editor (the offline set leaves them alone, KN-4). */
  openDocs(): ReadonlySet<string> {
    return new Set(this.docs.keys());
  }

  /** The pages with unsent changes on this device. */
  setUnsent(pageIds: Iterable<string>): void {
    this.unsent = new Set(pageIds);
    this.update();
  }

  /** The outbox's waiting ops (KN-3). */
  setOutbox(state: OutboxSourceState): void {
    this.outbox = { pageIds: [...state.pageIds], networkError: state.networkError };
    this.update();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SyncIndicator => this.snapshot;

  private inputs(): SyncInputs {
    return { online: this.online, docs: this.docs, unsent: this.unsent, outbox: this.outbox };
  }

  private update(): void {
    const next = deriveIndicator(this.inputs());
    if (sameIndicator(next, this.snapshot)) return;
    this.snapshot = next;
    for (const l of [...this.listeners]) l();
  }
}

const IDLE: SyncIndicator = { state: "idle" };

/** The app's one store. The server render sees "idle". */
export const syncStatus = new SyncStatusStore(
  typeof navigator === "undefined" || typeof navigator.onLine !== "boolean" ? true : navigator.onLine,
);

/** For `useSyncExternalStore`'s server snapshot. */
export function idleIndicator(): SyncIndicator {
  return IDLE;
}
