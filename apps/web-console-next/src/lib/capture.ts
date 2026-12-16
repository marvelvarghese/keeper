/**
 * New note (keeper-core KP-10): the member types anything, and it is saved to
 * a page Keeper suggests, a new page, or a page they choose.
 *
 *   - `noteParts` turns the text into a page title (its first line) and the
 *     lines that go under it;
 *   - `suggestPage` proposes the page whose title shares words with the note
 *     and says which words, so the screen can show why before anything is
 *     saved. It reads titles only: matching a note against what a page says
 *     is the server's to do, and is not built;
 *   - `appendNoteToDoc` adds the note after a page's last block, under the
 *     day's date, in the page's Yjs document; `removeBlocksFromDoc` takes it
 *     out again (Undo);
 *   - `appendNoteToPage` and `removeNoteFromPage` do that for a page: online,
 *     against the server's document (load, change, save the difference);
 *     offline, in the device's copy, listed as unsent so the app sends it
 *     when the network is back (KN-2). A page that is not on the device
 *     cannot be added to offline.
 *
 * Plain TypeScript with everything injected, so the tests drive it with
 * fake-indexeddb and a fake server.
 */

import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import type { DocSyncAnswer } from "./doc-sync";
import { bindLocalDoc, hasContent, isUnreachable, localDocName } from "./local-doc";
import { quickNoteLines } from "./quick-note";

/** Longest title taken from a note's first line. */
export const NOTE_TITLE_MAX = 80;

/** The note as a page: a title and the lines under it. */
export interface NoteParts {
  title: string;
  lines: string[];
}

function dropLeadingBlank(lines: string[]): string[] {
  let start = 0;
  while (start < lines.length && lines[start]!.trim() === "") start++;
  return lines.slice(start);
}

/** The first sentence or clause of `line`, at most `NOTE_TITLE_MAX` characters, cut at a word. */
function titleFrom(line: string): string {
  const flat = line.replace(/\s+/g, " ").trim();
  const sentence = /^(.+?)[.!?:](\s|$)/.exec(flat)?.[1] ?? flat;
  if (sentence.length <= NOTE_TITLE_MAX) return sentence;
  const cut = sentence.slice(0, NOTE_TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return (space > NOTE_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trim();
}

/**
 * A short first line followed by more is a title and its text. Anything else
 * (one line, or a long first line) keeps every line as text and takes its
 * title from the start of the first, so nothing typed is left out of the page.
 */
export function noteParts(text: string): NoteParts {
  const lines = dropLeadingBlank(quickNoteLines(text));
  if (lines.length === 0) return { title: "", lines: [] };
  const first = lines[0]!.trim();
  if (lines.length > 1 && first.length <= NOTE_TITLE_MAX) {
    return { title: first.replace(/[:.]$/, "").trim(), lines: dropLeadingBlank(lines.slice(1)) };
  }
  const title = titleFrom(first);
  // A single short line is the title alone.
  if (lines.length === 1 && title === first.replace(/[.!?:]$/, "")) return { title, lines: [] };
  return { title, lines };
}

// --- The suggestion ------------------------------------------------------------

/** Words too common to say anything about where a note belongs. */
const STOP = new Set(
  (
    "the and for with from that this these those have has had not but are was were will would should could can may " +
    "into onto over under about after before then than them they their there here what when where which who whom why how " +
    "you your our ours his her its not all any some more most also just only very much many new old one two page pages " +
    "note notes todo list plan plans meeting meetings"
  ).split(" "),
);

/** The words of `text` that can tell pages apart: lower case, 3 letters or more, plural `s` dropped. */
export function noteWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    const word = raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw;
    if (!STOP.has(word) && !out.includes(word)) out.push(word);
  }
  return out;
}

export interface PageSuggestion<T> {
  page: T;
  /** The title's words found in the note, as the title spells them. */
  matched: string[];
}

/**
 * The page a note most likely belongs to, by its title: the page with the
 * most title words found in the note, provided at least half of its title's
 * telling words are there. Between equals, the earlier in `pages` wins (the
 * caller passes them most recently edited first). Null when nothing fits.
 */
export function suggestPage<T extends { id: string; title: string }>(
  text: string,
  pages: ReadonlyArray<T>,
): PageSuggestion<T> | null {
  const words = new Set(noteWords(text));
  if (words.size === 0) return null;
  let best: { page: T; matched: string[]; cover: number } | null = null;
  for (const page of pages) {
    const spelled = page.title.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const seen = new Set<string>();
    const matched: string[] = [];
    let telling = 0;
    for (const original of spelled) {
      const [word] = noteWords(original);
      if (!word || seen.has(word)) continue;
      seen.add(word);
      telling++;
      if (words.has(word)) matched.push(original);
    }
    if (matched.length === 0 || matched.length * 2 < telling) continue;
    const cover = matched.length / telling;
    if (!best || matched.length > best.matched.length || (matched.length === best.matched.length && cover > best.cover)) {
      best = { page, matched, cover };
    }
  }
  return best ? { page: best.page, matched: best.matched } : null;
}

/** "17 December 2026": the line a day's notes are added under. */
export function noteDateLine(now: Date, locale?: string): string {
  return now.toLocaleDateString(locale ?? "en-GB", { day: "numeric", month: "long", year: "numeric" });
}

// --- The page's document -------------------------------------------------------

const PARAGRAPH_DEFAULTS: Record<string, string> = {
  backgroundColor: "default",
  textColor: "default",
  textAlignment: "left",
};

/** The document's one top-level group of blocks, or null if it has none (not a page's document yet). */
function rootGroup(doc: Y.Doc): Y.XmlElement | null {
  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  const group = fragment.length > 0 ? fragment.get(0) : null;
  return group instanceof Y.XmlElement && group.nodeName === "blockGroup" ? group : null;
}

/**
 * The root group, made when the document is still empty (a page created blank
 * and never opened: the server holds no blocks for it yet). Null when the
 * document holds something other than a page's blocks.
 */
function rootGroupOrNew(doc: Y.Doc): Y.XmlElement | null {
  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  if (fragment.length > 0) return rootGroup(doc);
  const group = new Y.XmlElement("blockGroup");
  doc.transact(() => fragment.insert(0, [group]));
  return group;
}

/** A top-level block's paragraph, if that is what it holds. */
function paragraphOf(block: unknown): Y.XmlElement | null {
  if (!(block instanceof Y.XmlElement) || block.nodeName !== "blockContainer" || block.length === 0) return null;
  const inner = block.get(0);
  return inner instanceof Y.XmlElement && inner.nodeName === "paragraph" ? inner : null;
}

function paragraphText(paragraph: Y.XmlElement): string {
  let text = "";
  for (let i = 0; i < paragraph.length; i++) {
    const part = paragraph.get(i);
    if (part instanceof Y.XmlText) text += part.toString().replace(/<[^>]+>/g, "");
  }
  return text;
}

export interface AppendNoteOptions {
  /** A line put before the note unless the page already has it at the top level (the day's date). */
  heading?: string;
  newBlockId: () => string;
}

/**
 * Add `lines` as paragraphs after the page's last block (before a trailing
 * empty paragraph, which stays last). Returns the new blocks' ids, or null
 * (nothing written) when the document holds something other than a page's
 * blocks. An empty document gets its group of blocks first.
 */
export function appendNoteToDoc(doc: Y.Doc, lines: readonly string[], opts: AppendNoteOptions): string[] | null {
  if (lines.length === 0) return rootGroup(doc) ? [] : null;
  const group = rootGroupOrNew(doc);
  if (!group) return null;

  let attrs = PARAGRAPH_DEFAULTS;
  let hasHeading = false;
  for (let i = 0; i < group.length; i++) {
    const paragraph = paragraphOf(group.get(i));
    if (!paragraph) continue;
    if (attrs === PARAGRAPH_DEFAULTS) attrs = paragraph.getAttributes() as Record<string, string>;
    if (opts.heading && paragraphText(paragraph).trim() === opts.heading) hasHeading = true;
  }
  const last = group.length > 0 ? group.get(group.length - 1) : null;
  const lastParagraph = paragraphOf(last);
  const trailingEmpty = lastParagraph !== null && (last as Y.XmlElement).length === 1 && lastParagraph.length === 0;
  const at = trailingEmpty ? group.length - 1 : group.length;

  const all = opts.heading && !hasHeading ? [opts.heading, ...lines] : [...lines];
  const ids: string[] = [];
  doc.transact(() => {
    const blocks: Y.XmlElement[] = [];
    for (const line of all) {
      const id = opts.newBlockId();
      ids.push(id);
      const block = new Y.XmlElement("blockContainer");
      block.setAttribute("id", id);
      const p = new Y.XmlElement("paragraph");
      for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
      if (line) p.insert(0, [new Y.XmlText(line)]);
      block.insert(0, [p]);
      blocks.push(block);
    }
    group.insert(at, blocks);
  });
  return ids;
}

/** Take top-level blocks out by id (Undo). Returns how many were there. */
export function removeBlocksFromDoc(doc: Y.Doc, ids: readonly string[]): number {
  const group = rootGroup(doc);
  if (!group || ids.length === 0) return 0;
  const wanted = new Set(ids);
  let removed = 0;
  doc.transact(() => {
    for (let i = group.length - 1; i >= 0; i--) {
      const block = group.get(i);
      if (block instanceof Y.XmlElement && wanted.has(block.getAttribute("id") ?? "")) {
        group.delete(i, 1);
        removed++;
      }
    }
  });
  return removed;
}

// --- A page, online or on the device ---------------------------------------------

/** What changing a page's document needs from the app. */
export interface PageNoteDeps {
  userId: string;
  orgId: string;
  /** The server's whole document as one Yjs update (`client.pages.getDoc(...).state`). */
  load: (pageId: string) => Promise<Uint8Array>;
  /** Send a Yjs update (`client.pages.saveDoc`). */
  save: (pageId: string, update: Uint8Array, stateVector: Uint8Array) => Promise<DocSyncAnswer>;
  /** Lists the page as holding unsent changes (use-device-sync's registry). */
  markUnsent: (pageId: string) => void;
  online: () => boolean;
  newBlockId?: () => string;
}

export type AppendNoteResult =
  /** On the server now. */
  | { status: "sent"; blockIds: string[] }
  /** In the device's copy; the app sends it when the network is back. */
  | { status: "kept"; blockIds: string[] }
  /** Offline, and this device has no copy of the page to add to. */
  | { status: "unavailable" };

const randomBlockId = (): string => globalThis.crypto.randomUUID();

/**
 * Change the server's document: load it, apply `change`, send the difference.
 * Returns what `change` returned, or "unreachable" when the server could not
 * be asked (so the caller falls back to the device). Other failures throw.
 */
async function changeOnServer<R>(
  deps: Pick<PageNoteDeps, "load" | "save">,
  pageId: string,
  change: (doc: Y.Doc) => R,
): Promise<R | "unreachable"> {
  const doc = new Y.Doc();
  try {
    let state: Uint8Array;
    try {
      state = await deps.load(pageId);
    } catch (err) {
      if (isUnreachable(err)) return "unreachable";
      throw err;
    }
    Y.applyUpdate(doc, state);
    const before = Y.encodeStateVector(doc);
    const result = change(doc);
    const update = Y.encodeStateAsUpdate(doc, before);
    // Nothing changed (an empty note, blocks already gone): nothing to send.
    if (update.byteLength > 2) {
      try {
        await deps.save(pageId, update, Y.encodeStateVector(doc));
      } catch (err) {
        if (isUnreachable(err)) return "unreachable";
        throw err;
      }
    }
    return result;
  } finally {
    doc.destroy();
  }
}

/** Change the device's copy of a page and list it as unsent. False when the device holds no copy. */
async function changeOnDevice(
  deps: Pick<PageNoteDeps, "userId" | "orgId" | "markUnsent">,
  pageId: string,
  change: (doc: Y.Doc) => boolean,
): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  const doc = new Y.Doc();
  const local = bindLocalDoc(localDocName(deps.userId, deps.orgId, pageId), doc);
  try {
    await local.whenSynced;
    if (!hasContent(doc)) return false;
    if (!change(doc)) return false;
    deps.markUnsent(pageId);
    return true;
  } finally {
    // Closing waits for y-indexeddb's write to finish.
    await local.destroy();
    doc.destroy();
  }
}

/** Add a note at the end of a page. Throws what the server refused with. */
export async function appendNoteToPage(
  deps: PageNoteDeps,
  pageId: string,
  lines: readonly string[],
  opts: { heading?: string } = {},
): Promise<AppendNoteResult> {
  const append: AppendNoteOptions = { newBlockId: deps.newBlockId ?? randomBlockId };
  if (opts.heading) append.heading = opts.heading;

  if (deps.online()) {
    const ids = await changeOnServer(deps, pageId, (doc) => appendNoteToDoc(doc, lines, append));
    if (ids !== "unreachable") return ids ? { status: "sent", blockIds: ids } : { status: "unavailable" };
  }
  let blockIds: string[] = [];
  const kept = await changeOnDevice(deps, pageId, (doc) => {
    const ids = appendNoteToDoc(doc, lines, append);
    if (!ids) return false;
    blockIds = ids;
    return true;
  });
  return kept ? { status: "kept", blockIds } : { status: "unavailable" };
}

/** Undo `appendNoteToPage`: take its blocks out again, the way they went in. False if it could not be done. */
export async function removeNoteFromPage(deps: PageNoteDeps, pageId: string, blockIds: readonly string[]): Promise<boolean> {
  if (blockIds.length === 0) return true;
  // A note kept on the device may not have reached the server yet: take it
  // out of both, and say it is done only if one of them held it.
  let fromServer = false;
  if (deps.online()) {
    const removed = await changeOnServer(deps, pageId, (doc) => removeBlocksFromDoc(doc, blockIds));
    fromServer = removed !== "unreachable" && removed > 0;
  }
  const fromDevice = await changeOnDevice(deps, pageId, (doc) => removeBlocksFromDoc(doc, blockIds) > 0);
  return fromServer || fromDevice;
}
