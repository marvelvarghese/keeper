import type { DocSyncClient } from "@/lib/doc-sync";

// Synced blocks (KB-4): the pure parts the editor uses.

const SYNCED_ID_RE = /^syn_[0-9a-f]{32}$/;

/** Whether `value` is a synced block's public id (`syn_<32 hex>`). */
export function isSyncedId(value: unknown): value is string {
  return typeof value === "string" && SYNCED_ID_RE.test(value);
}

/**
 * What "Copy and sync" puts on the clipboard: the marker agents read and
 * write in Markdown (`@saas/blocks/markdown`), which pasting into a page
 * turns back into the synced block.
 */
export function syncedClipboardText(syncedId: string): string {
  return `<!-- synced ${syncedId} -->\n\n<!-- /synced -->`;
}

/** The synced id in pasted text that is nothing but a synced block's marker, else null. */
export function syncedIdFromPaste(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = /^\s*<!--\s*synced\s+(syn_[0-9a-f]{32})(?:\s+[^>]*)?\s*-->\s*(?:<!--\s*\/synced\s*-->\s*)?$/.exec(text);
  return m ? m[1]! : null;
}

/** "Synced · 3 pages", or "Synced" when it is shown on one page the reader can open. */
export function syncedLabel(pageCount: number): string {
  return pageCount > 1 ? `Synced · ${pageCount} pages` : "Synced";
}

/** The part of the SDK's `client.pages` a synced block's autosave goes through. */
export interface SyncedDocPages {
  saveSyncedDoc(
    orgId: string,
    syncedId: string,
    input: { update: Uint8Array; stateVector?: Uint8Array; schemaVersion?: number },
    opts?: { keepalive?: boolean },
  ): Promise<{ seq: number; update: Uint8Array }>;
  pullSyncedDoc(
    orgId: string,
    syncedId: string,
    stateVector?: Uint8Array,
    opts?: { keepalive?: boolean },
    schemaVersion?: number,
  ): Promise<{ seq: number; update: Uint8Array }>;
}

/** The autosave loop's client for a synced block's document (lib/doc-sync.ts). */
export function createSyncedDocSyncClient(pages: SyncedDocPages, orgId: string, syncedId: string, schemaVersion: number): DocSyncClient {
  return {
    save: (input, opts) => pages.saveSyncedDoc(orgId, syncedId, { ...input, schemaVersion }, opts?.keepalive ? { keepalive: true } : {}),
    pull: (stateVector) => pages.pullSyncedDoc(orgId, syncedId, stateVector, {}, schemaVersion),
  };
}

/**
 * Blocks to put in the page in place of a synced block ("Unsync"): its
 * content as ordinary blocks, without ids (the page gives them new ones), and
 * never a synced block inside (one cannot hold another).
 */
export function unsyncedBlocks(document: unknown): Array<Record<string, unknown>> {
  const strip = (list: unknown): Array<Record<string, unknown>> => {
    if (!Array.isArray(list)) return [];
    const out: Array<Record<string, unknown>> = [];
    for (const b of list) {
      if (typeof b !== "object" || b === null) continue;
      const rest = { ...(b as Record<string, unknown>) };
      const children = rest.children;
      delete rest.id;
      delete rest.children;
      if (rest.type === "syncedBlock") continue;
      out.push({ ...rest, children: strip(children) });
    }
    return out;
  };
  const blocks = strip(document);
  return blocks.length > 0 ? blocks : [{ type: "paragraph", children: [] }];
}
