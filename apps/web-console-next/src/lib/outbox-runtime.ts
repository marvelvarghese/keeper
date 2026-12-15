/**
 * The app's outboxes (keeper-offline KN-3): one per workspace, registered by
 * the frame (components/app/use-outbox.ts) and found here by everything that
 * must wait for a page made on this device to reach the server before it
 * asks the server about it: the page's record, its document load, and its
 * document saves.
 *
 * Also: the first content of a page made here. Its device copy is given the
 * deterministic seed (KN-1, `seedUpdateForPage`) when the page is created, so
 * it can be opened and written in offline; the server seeds the same bytes
 * when the create lands, and the two merge as one root.
 */

import * as Y from "yjs";
import { bindLocalDoc, hasContent, localDocName } from "./local-doc";
import { noteOpened } from "./offline-runtime";
import type { Outbox } from "./outbox";

const outboxes = new Map<string, Outbox>();
const arrivals = new Map<string, Set<() => void>>();

/** The frame's outbox for a workspace; returns the unregister. */
export function registerOutbox(orgId: string, outbox: Outbox): () => void {
  outboxes.set(orgId, outbox);
  const waiting = arrivals.get(orgId);
  arrivals.delete(orgId);
  waiting?.forEach((wake) => wake());
  return () => {
    if (outboxes.get(orgId) === outbox) outboxes.delete(orgId);
  };
}

/** Sign-out (KN-4 fix): stop every outbox in this page before the wipe. */
export function disposeAllOutboxes(): void {
  for (const outbox of outboxes.values()) outbox.dispose();
  outboxes.clear();
}

export function outboxFor(orgId: string): Outbox | null {
  return outboxes.get(orgId) ?? null;
}

/**
 * On a cold start a screen may ask about a page in the same commit that
 * mounts the frame, whose effect registers the outbox (children's effects
 * run first): wait for it that long, at most.
 */
const REGISTER_WAIT_MS = 2000;

function registered(orgId: string, ms: number): Promise<Outbox | null> {
  return new Promise((resolve) => {
    let set = arrivals.get(orgId);
    if (!set) {
      set = new Set();
      arrivals.set(orgId, set);
    }
    const own = set;
    const wake = () => {
      clearTimeout(timer);
      own.delete(wake);
      resolve(outboxes.get(orgId) ?? null);
    };
    const timer = setTimeout(wake, ms);
    own.add(wake);
  });
}

/**
 * Resolves when the server has the page: at once for any page not created
 * on this device, else when its create lands. `failOffline` turns the wait
 * into an immediate network-like error while the browser is offline, for
 * callers that would rather fall back to the device's copy.
 */
export async function awaitPageCreated(orgId: string, pageId: string, opts: { failOffline?: boolean } = {}): Promise<void> {
  // An outbox replaced while waiting (the person became known, the token
  // changed) lets its waiters go; ask the one that replaced it.
  for (let i = 0; i < 5; i++) {
    const outbox = outboxes.get(orgId) ?? (await registered(orgId, REGISTER_WAIT_MS));
    if (!outbox) return;
    // Ops left by an earlier session are known once the store has been read.
    await outbox.whenLoaded();
    if (!outbox.isPendingCreate(pageId)) return;
    await outbox.whenCreated(pageId, opts);
    if (outboxes.get(orgId) === outbox) return;
  }
}

/**
 * Give a page made on this device its first content: the seed the server
 * will make for it, byte for byte. Nothing is written if the device already
 * holds the page.
 */
export async function seedLocalPage(userId: string, orgId: string, pageId: string): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  const { seedUpdateForPage } = await import("@saas/blocks/seed");
  const doc = new Y.Doc();
  const local = bindLocalDoc(localDocName(userId, orgId, pageId), doc);
  try {
    await local.whenSynced;
    if (hasContent(doc)) return false;
    Y.applyUpdate(doc, seedUpdateForPage(pageId));
    // Made here: part of the offline set as a page just opened (KN-4).
    void noteOpened(userId, orgId, pageId);
    return true;
  } finally {
    // Closing waits for y-indexeddb's write of the update to finish.
    await local.destroy();
    doc.destroy();
  }
}
