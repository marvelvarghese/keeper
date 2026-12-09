// The one merge function. Every write to a page's content goes through
// `mergeUpdate` — the browser's autosave today, the live room and the MCP
// tools later. Nothing in this module knows about HTTP.
//
// A page's content is a Yjs document. `kp_page_docs.state_b64` holds it and is
// the source of truth; `kp_blocks` is a projection rebuilt from it in the same
// atomic batch, so a reader of the projection is never ahead of or behind the
// document.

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
import { getEditor } from "./editor.js";
import { projectBlocks } from "./project.js";

/** Whole-merge attempts before giving up on a page under heavy contention. */
const MAX_ATTEMPTS = 5;

export interface MergeActor {
  /** Public subject id (`usr_…`, or a service principal's). */
  subjectId: string;
  /** `user` is a person; anything else is treated as an agent. */
  subjectType: string;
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

async function projectDoc(doc: Y.Doc): Promise<BlockRow[]> {
  const editor = await getEditor();
  return projectBlocks(editor.yXmlFragmentToBlocks(doc.getXmlFragment(PAGE_DOC_FRAGMENT)));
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

    let blocks: BlockRow[];
    try {
      blocks = await projectDoc(doc);
    } catch {
      // The update decoded, but what it built is not a document this editor
      // can read. Refuse it rather than store content nobody can open.
      return { ok: false, error: "invalid_update" };
    }

    const now = clock();
    const keep = options.versionRetention ?? PAGE_VERSION_RETENTION;
    let version: SaveDocVersionInput | null = null;
    if (!options.skipVersion) {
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

    const saved = await repo.saveDoc({
      orgId: input.orgId,
      pageId: input.pageId,
      expectedSeq: stored.value.seq,
      stateB64: bytesToBase64(after),
      blocks,
      actor: input.actor.subjectId,
      actorType: input.actor.subjectType,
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

/**
 * Build the Yjs update that appends `blocks` to the end of a document, given
 * that document's current state (null for a page with no document yet).
 *
 * The blocks are written into the SAME Yjs document the page already has —
 * existing blocks keep their Yjs identity and their ids, so the update is a
 * small diff that merges cleanly with whatever people are typing meanwhile.
 * (Building a fresh document from "old blocks + new blocks" would instead
 * duplicate the page when merged.) Blocks without an id get one.
 */
export async function buildAppendBlocksUpdate(
  state: Uint8Array | null,
  blocks: PageBlockInput[],
): Promise<Uint8Array> {
  const editor = await getEditor();
  const doc = new Y.Doc();
  if (state) Y.applyUpdate(doc, state);
  const baseline = Y.encodeStateVector(doc);

  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  const existing = editor.yXmlFragmentToBlocks(fragment);
  editor.blocksToYXmlFragment([...existing, ...blocks], fragment);

  return Y.encodeStateAsUpdate(doc, baseline);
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
  try {
    const update = await buildAppendBlocksUpdate(loaded.value.seq === 0 ? null : loaded.value.state, input.blocks);
    return { ok: true, value: { update, seq: loaded.value.seq } };
  } catch {
    return { ok: false, error: "invalid_update" };
  }
}
