/**
 * Unsynced changes (keeper-offline KN-4, design §5): a page's edits the
 * server refused after reconnect stay on the device, are never retried under
 * another identity, and are listed under Settings → My account → "Unsynced
 * changes" with Export as Markdown and Discard.
 *
 *   refused      403 `forbidden`, 404 `not_found`, 409 `page_in_trash`,
 *                409 `schema_too_new`, 413 `doc_too_large`: an answer about
 *                the page. Not a network error, a 5xx, a 429 or a 401 (the
 *                session ended: nothing is decided until the person signs in
 *                again). A page create the outbox saw refused (KN-3) is listed
 *                too when its device copy holds text.
 *   export       the device copy's Yjs document to Markdown, in the browser
 *                (BlockNote's `blocksToMarkdownLossy` needs a DOM); the
 *                converter is injected so this file stays plain TypeScript.
 *   discard      deletes the device copy and the entry, after a confirm.
 *
 * The list is a small store per person and workspace for React's
 * `useSyncExternalStore`, over offline-store.ts's `unsynced` records.
 */

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { isNetworkError } from "./doc-sync";
import type { OfflineStore, UnsyncedEntry, UnsyncedReason } from "./offline-store";

/** The reason a save was refused for good, or null when it may still go through later. */
export function refusalReason(err: unknown): UnsyncedReason | null {
  if (isNetworkError(err)) return null;
  const code = (err as { code?: unknown } | null)?.code;
  switch (code) {
    case "forbidden":
      return "forbidden";
    case "not_found":
      return "not_found";
    case "page_in_trash":
      return "trashed";
    case "schema_too_new":
      return "schema";
    case "doc_too_large":
      return "too_large";
    default:
      return null;
  }
}

/** One line for the list. */
export function reasonLabel(reason: UnsyncedReason): string {
  switch (reason) {
    case "forbidden":
      return "You no longer have access to this page.";
    case "not_found":
      return "This page was deleted.";
    case "trashed":
      return "This page is in the trash.";
    case "schema":
      return "Written by a newer version of Keeper.";
    case "too_large":
      return "Too large to save.";
    case "create_refused":
      return "The page couldn't be created.";
  }
}

/** Whether a page's document holds any text (a refused create's copy is only worth keeping then). */
export function docHasText(doc: Y.Doc): boolean {
  const walk = (node: Y.XmlFragment | Y.XmlElement): boolean => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) {
        if (child.toString().replace(/<[^>]*>/g, "").trim().length > 0) return true;
      } else if (child instanceof Y.XmlElement) {
        if (walk(child)) return true;
      }
    }
    return false;
  };
  return walk(doc.getXmlFragment(PAGE_DOC_FRAGMENT));
}

/** A file name for an exported page: its title, made safe, `.md`. */
export function markdownFileName(title: string): string {
  const safe = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  return `${safe || "Untitled"}.md`;
}

/** The Markdown of a document, with the page's title as its heading. */
export function withTitle(title: string, body: string): string {
  const heading = title.trim() ? `# ${title.trim()}\n\n` : "";
  return `${heading}${body.trim()}\n`;
}

export interface ExportDeps {
  /** Open the device copy of the page (y-indexeddb), synced; and close it after. */
  openDoc(pageId: string): Promise<{ doc: Y.Doc; close: () => Promise<void> }>;
  /** Yjs document to Markdown (BlockNote, in the browser). */
  toMarkdown(doc: Y.Doc): Promise<string>;
  /** Hand the file to the person (a download). */
  save(fileName: string, text: string): void;
}

/** Export as Markdown: the device copy, converted, saved as a file. Resolves with the file name. */
export async function exportUnsynced(entry: UnsyncedEntry, deps: ExportDeps): Promise<string> {
  const { doc, close } = await deps.openDoc(entry.pageId);
  try {
    const name = markdownFileName(entry.title);
    deps.save(name, withTitle(entry.title, await deps.toMarkdown(doc)));
    return name;
  } finally {
    await close();
  }
}

type Listener = () => void;

/** The list of one person's unsynced changes in one workspace. */
export class UnsyncedList {
  private entries: UnsyncedEntry[] = [];
  private readonly listeners = new Set<Listener>();
  private loaded: Promise<void> | null = null;

  constructor(
    private readonly store: OfflineStore,
    private readonly deleteDoc: (pageId: string) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Read what earlier sessions left. */
  load(): Promise<void> {
    if (!this.loaded) {
      this.loaded = this.store
        .listUnsynced()
        .then((list) => this.set(list))
        .catch(() => undefined);
    }
    return this.loaded;
  }

  /** Keep a page's refused edits. */
  async add(pageId: string, title: string, reason: UnsyncedReason): Promise<void> {
    const entry: UnsyncedEntry = { pageId, title, reason, at: this.now() };
    try {
      await this.store.putUnsynced(entry);
    } catch {
      // Not kept past this tab; still listed now.
    }
    this.set([...this.entries.filter((e) => e.pageId !== pageId), entry]);
  }

  has(pageId: string): boolean {
    return this.entries.some((e) => e.pageId === pageId);
  }

  /** The server took the page's changes after all (access came back): no longer unsynced. */
  async resolved(pageId: string): Promise<void> {
    if (!this.has(pageId)) return;
    await this.store.deleteUnsynced(pageId).catch(() => undefined);
    this.set(this.entries.filter((e) => e.pageId !== pageId));
  }

  /** Discard: delete the device copy and the entry. */
  async discard(pageId: string): Promise<void> {
    await this.deleteDoc(pageId);
    await this.store.deleteUnsynced(pageId).catch(() => undefined);
    this.set(this.entries.filter((e) => e.pageId !== pageId));
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): readonly UnsyncedEntry[] => this.entries;

  private set(list: UnsyncedEntry[]): void {
    this.entries = [...list].sort((a, b) => b.at - a.at);
    for (const l of [...this.listeners]) l();
  }
}

const EMPTY: readonly UnsyncedEntry[] = [];

/** For `useSyncExternalStore`'s server snapshot. */
export function noUnsynced(): readonly UnsyncedEntry[] {
  return EMPTY;
}
