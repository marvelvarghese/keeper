// The one merge function. Every write to a page's content goes through
// `mergeUpdate` — the browser's autosave today, the live room and the MCP
// tools later. Nothing in this module knows about HTTP.
//
// A page's content is a Yjs document. `kp_page_docs.state_b64` holds it and is
// the source of truth; `kp_blocks` is a projection rebuilt from it in the same
// atomic batch, so a reader of the projection is never ahead of or behind the
// document. There is no second, later write of the projection and nothing to
// repair: a projection too large for that one batch refuses the merge
// (`doc_too_large`).
//
// READING NEVER WRITES. The editor's conversions delete, from the Yjs document
// they are given, any node their schema cannot build (see editor.ts). So the
// document that is stored is never passed to them: the projection is read from
// a throwaway copy, and an append builds its new blocks in a scratch document
// and copies only those nodes across.

import * as Y from "yjs";
import {
  PAGE_DOC_FRAGMENT,
  PAGE_DOC_MAX_BYTES,
  PAGE_VERSION_AUTOSAVE_INTERVAL_MS,
  PAGE_VERSION_RETENTION,
  type PageBlockInput,
} from "@saas/contracts/pages";
import type { SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import {
  createPagesRepository,
  type BlockRow,
  type PagesRepository,
  type SaveDocVersionInput,
} from "@saas/db/pages";
import { base64ToBytes, bytesToBase64 } from "../base64.js";
import { getEditor, type DocEditor } from "./editor.js";
import { projectBlocks } from "./project.js";

/** Whole-merge attempts before giving up on a page under heavy contention. */
const MAX_ATTEMPTS = 5;

export interface MergeActor {
  /** Public subject id (`usr_…`, or a service principal's). */
  subjectId: string;
  /** `user` is a person; anything else is treated as an agent. */
  subjectType: string;
  /** When set (`agc_…`), writes `updated_by = agc_…`, an agent version, and a before-state version. */
  agentConnectionId?: string | undefined;
}

export interface MergeUpdateInput {
  orgId: Uuid;
  pageId: Uuid;
  /** A Yjs update, v1 encoding. */
  update: Uint8Array;
  /** The caller's state vector; the result's `update` is the diff against it. */
  stateVector?: Uint8Array | undefined;
  actor: MergeActor;
}

export type MergeErrorCode =
  | "not_found"
  | "page_in_trash"
  /** Over `PAGE_DOC_MAX_BYTES`, or a projection that would not fit the one atomic batch. */
  | "doc_too_large"
  /** The bytes are not a Yjs update, or the document they produce cannot be read. */
  | "invalid_update"
  | "invalid_state_vector"
  /** Lost the optimistic race `MAX_ATTEMPTS` times; the caller may simply retry. */
  | "conflict"
  /** Storage failed, or the editor could not be loaded. Nothing about the request is wrong. */
  | "internal";

export type MergeResult<T> = { ok: true; value: T } | { ok: false; error: MergeErrorCode };

export interface MergedDoc {
  /** The document's sequence number after this merge. */
  seq: number;
  /** What the caller lacks: the Yjs diff against its state vector (the whole document if it sent none). */
  update: Uint8Array;
}

export interface MergeOptions {
  /** The clock, injectable so the ten-minute version rule can be tested. */
  now?: () => Date;
  /**
   * Write no version row for this merge. Only the seed written when a page is
   * created uses it: an empty first paragraph is not an edit worth restoring.
   */
  skipVersion?: boolean;
  /** Replaces the repository built from `db` (tests). */
  repo?: PagesRepository;
  /** How many versions the page keeps; `PAGE_VERSION_RETENTION` unless a test says otherwise. */
  versionRetention?: number;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function docFromState(stateB64: string | null): Y.Doc | null {
  const doc = new Y.Doc();
  if (stateB64 === null) return doc;
  const bytes = base64ToBytes(stateB64);
  if (!bytes) return null;
  try {
    Y.applyUpdate(doc, bytes);
  } catch {
    return null;
  }
  return doc;
}

/**
 * The block rows of an encoded document. Read from a throwaway copy: the
 * editor deletes what it cannot read from the document it is handed.
 */
function projectState(editor: DocEditor, state: Uint8Array): BlockRow[] {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, state);
  return projectBlocks(editor.yXmlFragmentToBlocks(copy.getXmlFragment(PAGE_DOC_FRAGMENT)));
}

/**
 * Merge a Yjs update into a page.
 *
 * 1. Load the stored document (an empty one if the page has none) and apply
 *    the update — Yjs makes that commutative and idempotent.
 * 2. Encode the new state and project it to block rows.
 * 3. Write, in ONE atomic batch: the document with `seq + 1`, the page's
 *    `updated_at` / `updated_by`, the block projection, and a version row when
 *    the actor is not a person (reason `agent`) or the page's newest version
 *    is older than ten minutes or absent (reason `autosave`) — and with a
 *    version, the delete that keeps the page's newest
 *    `PAGE_VERSION_RETENTION`.
 * 4. Return the new `seq` and the diff the caller lacks.
 *
 * CONCURRENCY. Two merges may overlap on one page. The write is optimistic on
 * `seq`: the batch aborts, writing nothing, unless the stored `seq` is still
 * the one this merge read (see `saveDoc`). The loser re-reads and merges
 * again, now on top of the winner's document, so neither update is lost. The
 * retry is safe precisely because applying a Yjs update twice is a no-op.
 *
 * An update that changes nothing (a replay, an idle autosave) writes nothing
 * and returns the current `seq`.
 */
export async function mergeUpdate(
  db: SqlExecutor,
  input: MergeUpdateInput,
  options: MergeOptions = {},
): Promise<MergeResult<MergedDoc>> {
  if (input.update.length > PAGE_DOC_MAX_BYTES) return { ok: false, error: "doc_too_large" };

  const repo = options.repo ?? createPagesRepository(db);
  const clock = options.now ?? (() => new Date());

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const stored = await repo.getPageDoc(input.orgId, input.pageId);
    if (!stored.ok) {
      return { ok: false, error: stored.error.kind === "not_found" ? "not_found" : "internal" };
    }
    if (stored.value.page.trashedAt) return { ok: false, error: "page_in_trash" };

    const doc = docFromState(stored.value.stateB64);
    if (!doc) return { ok: false, error: "internal" };

    const before = Y.encodeStateAsUpdate(doc);
    try {
      Y.applyUpdate(doc, input.update);
    } catch {
      return { ok: false, error: "invalid_update" };
    }
    const after = Y.encodeStateAsUpdate(doc);

    let diff: Uint8Array;
    try {
      diff = input.stateVector ? Y.encodeStateAsUpdate(doc, input.stateVector) : after;
    } catch {
      return { ok: false, error: "invalid_state_vector" };
    }

    if (sameBytes(before, after)) {
      return { ok: true, value: { seq: stored.value.seq, update: diff } };
    }
    if (after.length > PAGE_DOC_MAX_BYTES) return { ok: false, error: "doc_too_large" };

    // Loading the editor is not part of judging the update: if the module
    // fails to load, nothing is wrong with what the caller sent.
    let editor: DocEditor;
    try {
      editor = await getEditor();
    } catch {
      return { ok: false, error: "internal" };
    }
    let blocks: BlockRow[];
    try {
      blocks = projectState(editor, after);
    } catch {
      // The update decoded, but what it built is not a document this editor
      // can read. Refuse it rather than store content nobody can open.
      return { ok: false, error: "invalid_update" };
    }

    const now = clock();
    const keep = options.versionRetention ?? PAGE_VERSION_RETENTION;
    const isAgentConnection = Boolean(input.actor.agentConnectionId);
    const effectiveActor = input.actor.agentConnectionId ?? input.actor.subjectId;
    const effectiveType = isAgentConnection ? "agent" : input.actor.subjectType;
    let version: SaveDocVersionInput | null = null;
    if (!options.skipVersion) {
      if (isAgentConnection) {
        const beforeVersion =
          stored.value.stateB64 !== null
            ? {
                id: crypto.randomUUID() as Uuid,
                actor: stored.value.page.updatedBy,
                actorType: stored.value.page.updatedBy.startsWith("agc_") ? "agent" : "user",
                stateB64: stored.value.stateB64,
                createdAt: new Date(now.getTime() - 1),
              }
            : undefined;
        version = beforeVersion
          ? { id: crypto.randomUUID() as Uuid, reason: "agent", beforeVersion, keep }
          : { id: crypto.randomUUID() as Uuid, reason: "agent", keep };
      } else {
        version =
          input.actor.subjectType === "user"
            ? {
                id: crypto.randomUUID() as Uuid,
                reason: "autosave",
                unlessNewerThan: new Date(now.getTime() - PAGE_VERSION_AUTOSAVE_INTERVAL_MS),
                keep,
              }
            : { id: crypto.randomUUID() as Uuid, reason: "agent", keep };
      }
    }

    const saved = await repo.saveDoc({
      orgId: input.orgId,
      pageId: input.pageId,
      expectedSeq: stored.value.seq,
      stateB64: bytesToBase64(after),
      blocks,
      actor: effectiveActor,
      actorType: effectiveType,
      now,
      version,
    });
    if (saved.ok) return { ok: true, value: { seq: saved.value.seq, update: diff } };
    if (saved.error.kind === "too_large") return { ok: false, error: "doc_too_large" };
    if (saved.error.kind !== "conflict") return { ok: false, error: "internal" };
    // Lost the race (or the page was trashed meanwhile): read again and redo.
  }

  return { ok: false, error: "conflict" };
}

/**
 * Give a new page its first document: one empty paragraph.
 *
 * WHY A PAGE IS SEEDED. A BlockNote document has one root node, and whoever
 * first writes to an empty Yjs fragment creates it. Two writers that each
 * start from nothing — two tabs opened on a brand-new page, or a person's tab
 * and an agent appending blocks — would each create their OWN root, and Yjs
 * would faithfully keep both: a document with two roots, of which an editor
 * shows one. Seeding at creation means every reader starts from the same root,
 * so everything written afterwards lands in one tree.
 *
 * It goes through `mergeUpdate` like every other content write, and it is best
 * effort: a page whose seed failed is still a valid page with an empty
 * document at seq 0.
 */
export async function seedDoc(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid; actor: MergeActor },
  options: Pick<MergeOptions, "repo" | "now"> = {},
): Promise<MergeResult<MergedDoc>> {
  let update: Uint8Array;
  try {
    update = await buildAppendBlocksUpdate(null, [{ type: "paragraph" }]);
  } catch {
    return { ok: false, error: "internal" };
  }
  return mergeUpdate(db, { ...input, update }, { ...options, skipVersion: true });
}

/**
 * Seed a page ONLY if its stored document is still at seq 0.
 *
 * Unlike `seedDoc` (which goes through `mergeUpdate` and would re-apply a
 * blank-doc seed on top of a concurrent winner's document, leaving two roots),
 * `ensureSeeded` checks `seq` inside its retry loop and returns at once when
 * `seq > 0`. If two callers race at `seq = 0`, one wins `expectedSeq = 0` and
 * the loser retries, sees `seq >= 1`, and returns that seq without writing.
 */
export async function ensureSeeded(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid; actor: MergeActor },
  options: Pick<MergeOptions, "repo" | "now"> = {},
): Promise<MergeResult<{ seq: number }>> {
  const repo = options.repo ?? createPagesRepository(db);
  const clock = options.now ?? (() => new Date());

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const stored = await repo.getPageDoc(input.orgId, input.pageId);
    if (!stored.ok) {
      return { ok: false, error: stored.error.kind === "not_found" ? "not_found" : "internal" };
    }
    if (stored.value.page.trashedAt) return { ok: false, error: "page_in_trash" };
    if (stored.value.seq > 0) {
      return { ok: true, value: { seq: stored.value.seq } };
    }

    let editor: DocEditor;
    try {
      editor = await getEditor();
    } catch {
      return { ok: false, error: "internal" };
    }

    let state: Uint8Array;
    let blocks: BlockRow[];
    try {
      state = appendUpdate(editor, null, [{ type: "paragraph" }]);
      blocks = projectState(editor, state);
    } catch {
      return { ok: false, error: "internal" };
    }

    const saved = await repo.saveDoc({
      orgId: input.orgId,
      pageId: input.pageId,
      expectedSeq: 0,
      stateB64: bytesToBase64(state),
      blocks,
      actor: input.actor.agentConnectionId ?? input.actor.subjectId,
      actorType: input.actor.agentConnectionId ? "agent" : input.actor.subjectType,
      now: clock(),
      version: null,
    });
    if (saved.ok) return { ok: true, value: { seq: saved.value.seq } };
    if (saved.error.kind !== "conflict") return { ok: false, error: "internal" };
    // Lost the race at seq 0: re-read and observe the winner's seq.
  }

  return { ok: false, error: "conflict" };
}

/** The stored document, whole. `seq` is 0 and `state` an empty document for a page that has none. */
export async function loadDoc(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid },
  options: Pick<MergeOptions, "repo"> = {},
): Promise<MergeResult<{ state: Uint8Array; seq: number; trashed: boolean }>> {
  const repo = options.repo ?? createPagesRepository(db);
  const stored = await repo.getPageDoc(input.orgId, input.pageId);
  if (!stored.ok) {
    return { ok: false, error: stored.error.kind === "not_found" ? "not_found" : "internal" };
  }
  const state =
    stored.value.stateB64 === null
      ? Y.encodeStateAsUpdate(new Y.Doc())
      : base64ToBytes(stored.value.stateB64);
  if (!state) return { ok: false, error: "internal" };
  return {
    ok: true,
    value: { state, seq: stored.value.seq, trashed: stored.value.page.trashedAt !== null },
  };
}

/** The block projection of a page, in document order, with the `seq` it was built from. */
export async function readBlocks(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid },
  options: Pick<MergeOptions, "repo"> = {},
): Promise<MergeResult<{ blocks: BlockRow[]; seq: number }>> {
  const repo = options.repo ?? createPagesRepository(db);
  const result = await repo.listBlocks(input.orgId, input.pageId);
  if (!result.ok) return { ok: false, error: "internal" };
  return { ok: true, value: result.value };
}

/** The stored document is not shaped like a page document; an append has nowhere to go. */
class UnreadableDocumentError extends Error {}

type XmlNode = Y.XmlElement | Y.XmlText;

/**
 * A deep, unattached copy of a Yjs XML node: element name, every attribute
 * whatever its type, text with its formatting, children in order. (Yjs's own
 * `clone()` has copied only string attributes in some releases.)
 */
function cloneXmlNode(node: unknown): XmlNode {
  if (node instanceof Y.XmlText) {
    const text = new Y.XmlText();
    text.applyDelta(node.toDelta());
    return text;
  }
  if (node instanceof Y.XmlElement) {
    const element = new Y.XmlElement(node.nodeName);
    const attributes = node.getAttributes() as Record<string, unknown>;
    for (const [name, value] of Object.entries(attributes)) {
      if (value !== undefined) element.setAttribute(name, value as string);
    }
    element.insert(0, node.toArray().map(cloneXmlNode));
    return element;
  }
  throw new Error("Unexpected node in a page document");
}

function rootBlockGroup(fragment: Y.XmlFragment): Y.XmlElement | null {
  for (const node of fragment.toArray()) {
    if (node instanceof Y.XmlElement && node.nodeName === "blockGroup") return node;
  }
  return null;
}

/**
 * The append itself (see `buildAppendBlocksUpdate`). Throws
 * `UnreadableDocumentError` for a document with no block group to append to,
 * and whatever the editor throws for blocks it cannot build.
 */
function appendUpdate(editor: DocEditor, state: Uint8Array | null, blocks: PageBlockInput[]): Uint8Array {
  const doc = new Y.Doc();
  if (state) Y.applyUpdate(doc, state);
  const baseline = Y.encodeStateVector(doc);
  if (blocks.length === 0) return Y.encodeStateAsUpdate(doc, baseline);

  // The new blocks, and nothing else, go through the editor — in a scratch
  // document, which is the only one it is allowed to rewrite.
  const scratch = editor.blocksToYXmlFragment(blocks, new Y.Doc().getXmlFragment(PAGE_DOC_FRAGMENT));
  const built = rootBlockGroup(scratch);
  if (!built) throw new Error("The editor built no blocks");

  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  doc.transact(() => {
    if (fragment.length === 0) {
      // No document yet (an unseeded page): this write creates the root.
      fragment.insert(0, scratch.toArray().map(cloneXmlNode));
      return;
    }
    const group = rootBlockGroup(fragment);
    if (!group) throw new UnreadableDocumentError("The page document has no block group");
    group.insert(group.length, built.toArray().map(cloneXmlNode));
  });

  return Y.encodeStateAsUpdate(doc, baseline);
}

/**
 * Build the Yjs update that appends `blocks` to the end of a document, given
 * that document's current state (null for a page with no document yet).
 *
 * AN APPEND ONLY ADDS. The update is nothing but the insertion of the new
 * blocks' nodes at the end of the document's root block group. The existing
 * content is not read through the editor and not rewritten, so:
 *   • existing blocks keep their Yjs identity and their ids, and the update
 *     merges, in either order, with whatever people are typing meanwhile;
 *   • a node the server's schema does not know — a block type from a newer
 *     editor — is left exactly as it is. (The editor would delete it: see
 *     editor.ts. That is why the new blocks are converted in a scratch
 *     document and then copied across node by node.)
 * Blocks without an id get one.
 */
export async function buildAppendBlocksUpdate(
  state: Uint8Array | null,
  blocks: PageBlockInput[],
): Promise<Uint8Array> {
  return appendUpdate(await getEditor(), state, blocks);
}

/**
 * The update that appends `blocks` to a page's current document. It writes
 * nothing: hand the result to `mergeUpdate`, like any other content write.
 */
export async function appendBlocksUpdate(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid; blocks: PageBlockInput[] },
  options: Pick<MergeOptions, "repo"> = {},
): Promise<MergeResult<{ update: Uint8Array; seq: number }>> {
  const loaded = await loadDoc(db, input, options);
  if (!loaded.ok) return loaded;
  if (loaded.value.trashed) return { ok: false, error: "page_in_trash" };
  let editor: DocEditor;
  try {
    editor = await getEditor();
  } catch {
    return { ok: false, error: "internal" };
  }
  try {
    const update = appendUpdate(editor, loaded.value.seq === 0 ? null : loaded.value.state, input.blocks);
    return { ok: true, value: { update, seq: loaded.value.seq } };
  } catch (err: unknown) {
    // Blocks the editor cannot build are the caller's; a stored document
    // with no place to append to is not.
    return { ok: false, error: err instanceof UnreadableDocumentError ? "internal" : "invalid_update" };
  }
}
