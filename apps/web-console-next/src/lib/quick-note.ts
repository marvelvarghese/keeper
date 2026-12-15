/**
 * A quick note (keeper-offline KN-6): a title and some text that become a
 * page at the top of a workspace, made the way the app makes any page, so it
 * works offline.
 *
 *   1. a `page.create` op with a client-chosen id goes into the workspace's
 *      outbox on the device (KN-3), to be sent in order with the rest;
 *   2. the page's device copy gets the deterministic seed (KN-1) and the text
 *      written into it: the first line in the seed paragraph, each further
 *      line a paragraph after it;
 *   3. the page is listed as holding unsent changes (KN-2), so the app sends
 *      the text once the create has landed, from this window or, if it closed
 *      first or was offline, from the next window of the app that is online.
 *
 * Plain TypeScript with everything injected, so the tests drive it with
 * fake-indexeddb and a fake client.
 */

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { oldestWorkspace, type LandingWorkspace } from "./landing";
import { newClientPageId, type Outbox } from "./outbox";
import { bindLocalDoc, localDocName } from "./local-doc";

/** Longest title the quick note sends (the page title limit is the server's). */
export const QUICK_NOTE_TITLE_MAX = 200;


/**
 * The workspace a quick note goes to: the one last opened on this device,
 * else the one last used anywhere (the profile), else the oldest.
 */
export function quickNoteWorkspace<T extends LandingWorkspace>(
  workspaces: ReadonlyArray<T>,
  localLastSlug: string | null,
  profileLastSlug: string | null,
): T | null {
  const bySlug = (slug: string | null) => (slug ? workspaces.find((w) => w.slug === slug) : undefined);
  const found = bySlug(localLastSlug) ?? bySlug(profileLastSlug);
  return found ?? oldestWorkspace(workspaces);
}

/** The title sent: trimmed, one line, at most `QUICK_NOTE_TITLE_MAX` characters. */
export function quickNoteTitle(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, QUICK_NOTE_TITLE_MAX);
}

/** The note's lines, trailing blank lines dropped. Empty for an empty note. */
export function quickNoteLines(body: string): string[] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  return lines;
}

/**
 * Write `lines` into a page document that holds the seed (one blockGroup
 * with one blockContainer holding an empty paragraph): the first line into
 * that paragraph, the rest as new paragraphs after it, shaped as BlockNote
 * shapes them. Returns false (and writes nothing) if the document is not a
 * bare seed, so a page that already has content is never written over.
 */
export function writeNoteIntoDoc(doc: Y.Doc, lines: readonly string[], newBlockId: () => string): boolean {
  if (lines.length === 0) return true;
  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  const group = fragment.length === 1 ? fragment.get(0) : null;
  if (!(group instanceof Y.XmlElement) || group.nodeName !== "blockGroup" || group.length !== 1) return false;
  const container = group.get(0);
  if (!(container instanceof Y.XmlElement) || container.nodeName !== "blockContainer" || container.length !== 1) return false;
  const paragraph = container.get(0);
  if (!(paragraph instanceof Y.XmlElement) || paragraph.nodeName !== "paragraph" || paragraph.length !== 0) return false;
  const attrs = paragraph.getAttributes() as Record<string, string>;

  doc.transact(() => {
    if (lines[0]) paragraph.insert(0, [new Y.XmlText(lines[0])]);
    const more: Y.XmlElement[] = [];
    for (const line of lines.slice(1)) {
      const block = new Y.XmlElement("blockContainer");
      block.setAttribute("id", newBlockId());
      const p = new Y.XmlElement("paragraph");
      for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
      if (line) p.insert(0, [new Y.XmlText(line)]);
      block.insert(0, [p]);
      more.push(block);
    }
    if (more.length > 0) group.insert(1, more);
  });
  return true;
}

/** What `createQuickNote` needs from the app. */
export interface QuickNoteDeps {
  outbox: Pick<Outbox, "enqueue">;
  userId: string;
  orgId: string;
  /** The seed bytes for a page (`@saas/blocks/seed`'s `seedUpdateForPage`). */
  seedUpdate: (pageId: string) => Uint8Array;
  /** Lists the page as holding unsent changes (use-device-sync's registry). */
  markUnsent: (pageId: string) => void;
  newPageId?: () => string;
  newBlockId?: () => string;
}

export interface QuickNoteResult {
  pageId: string;
  title: string;
  /** Whether the text reached the device copy (false: the page holds the seed only). */
  written: boolean;
}

/**
 * Make the page and its content on the device. Resolves once both are
 * stored, not when the server has them; throws if the outbox refused to
 * store the create (nothing else is written then).
 */
export async function createQuickNote(
  deps: QuickNoteDeps,
  note: { title: string; body: string },
): Promise<QuickNoteResult> {
  const pageId = (deps.newPageId ?? newClientPageId)();
  const title = quickNoteTitle(note.title);
  const lines = quickNoteLines(note.body);

  await deps.outbox.enqueue({ kind: "page.create", id: pageId, parentId: null, title }, { label: title || "Untitled" });

  let written = false;
  if (typeof indexedDB !== "undefined") {
    const doc = new Y.Doc();
    const local = bindLocalDoc(localDocName(deps.userId, deps.orgId, pageId), doc);
    try {
      await local.whenSynced;
      Y.applyUpdate(doc, deps.seedUpdate(pageId));
      written = writeNoteIntoDoc(doc, lines, deps.newBlockId ?? (() => globalThis.crypto.randomUUID()));
    } finally {
      // Closing waits for y-indexeddb's write to finish.
      await local.destroy();
      doc.destroy();
    }
    if (lines.length > 0) deps.markUnsent(pageId);
  }
  return { pageId, title, written };
}
