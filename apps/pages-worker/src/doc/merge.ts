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
  PAGE_VERSION_PAUSE_MS,
  PAGE_VERSION_RETENTION,
  type PageBlockInput,
} from "@saas/contracts/pages";
import type { SqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import {
  createPagesRepository,
  createSyncedRepository,
  type BlockRow,
  type PagesRepository,
  type SaveDocVersionInput,
  type SyncedRef,
} from "@saas/db/pages";
import { uuidFromPublicId } from "@saas/db/ids";
import { base64ToBytes, bytesToBase64 } from "../base64.js";
import { pagePublicId } from "../ids.js";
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
  /**
   * The internal worker the write came through (`meetings-worker`; KG-4).
   * Like an agent write it stores the state before it and a version of its
   * own (reason `agent`), but the version keeps the person as its actor and
   * names the worker in `via`. Ignored when `agentConnectionId` is set.
   */
  via?: string | undefined;
}

export interface MergeUpdateInput {
  orgId: Uuid;
  pageId: Uuid;
  /** A Yjs update, v1 encoding. */
  update: Uint8Array;
  /** The caller's state vector; the result's `update` is the diff against it. */
  stateVector?: Uint8Array | undefined;
  actor: MergeActor;
  /**
   * The editor schema version of the app that built `update` (KB-1). When
   * set, the merge is refused with `schema_too_new` if the stored document
   * was written by a newer version (that app would delete what it cannot
   * read), and otherwise the document's version rises to it. Absent, the
   * write was built here, by this worker's own editor: it is not checked
   * (the server's conversions read copies) and stamps `BLOCKS_SCHEMA_VERSION`.
   */
  clientSchemaVersion?: number | undefined;
}

export type MergeErrorCode =
  | "not_found"
  | "block_not_found"
  | "page_in_trash"
  /** Over `PAGE_DOC_MAX_BYTES`, or a projection that would not fit the one atomic batch. */
  | "doc_too_large"
  /** The bytes are not a Yjs update, or the document they produce cannot be read. */
  | "invalid_update"
  | "invalid_state_vector"
  /** Lost the optimistic race `MAX_ATTEMPTS` times; the caller may simply retry. */
  | "conflict"
  /** The document was written by a newer editor schema than the caller's (KB-1). */
  | "schema_too_new"
  /** Storage failed, or the editor could not be loaded. Nothing about the request is wrong. */
  | "internal";

export type MergeResult<T> =
  | { ok: true; value: T }
  /** `schemaVersion` is the stored document's, with `schema_too_new`. */
  | { ok: false; error: MergeErrorCode; schemaVersion?: number };

export interface MergedDoc {
  /** The document's sequence number after this merge. */
  seq: number;
  /** What the caller lacks: the Yjs diff against its state vector (the whole document if it sent none). */
  update: Uint8Array;
  /**
   * The version row this merge wrote, when it always writes one (an agent
   * connection or an internal caller); null otherwise or when nothing changed.
   */
  versionId: string | null;
  /** The version kept of the document just before, with such a one; null when there was no document. */
  beforeVersionId?: string | null;
}

export interface MergeOptions {
  /** For a restore: blocks someone has commented on. One that is on the page and not in the version is a conflict. */
  commented?: ReadonlySet<string>;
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
  /**
   * When set, refuse to merge on top of a newer `seq` (returns `"conflict"` so
   * the caller can rebuild a position/node-sensitive update from fresh state).
   */
  expectedSeq?: number;
  /**
   * KC-2: told, after the merge is stored, what it changed (a Yjs update
   * against the document as it was). Not called when nothing changed. The
   * doc routes use it to push the change to the page's live room.
   */
  onApplied?: ((change: Uint8Array) => void) | undefined;
  /**
   * KC-4: `restore` makes the merge always write a version with that reason,
   * and keep the state just before it as a version too (the agent rule), so a
   * restore can itself be undone.
   */
  versionReason?: "restore" | undefined;
  /** KC-13: the person asked to save (Cmd-S): write a checkpoint of its own. */
  checkpoint?: boolean | undefined;
  /**
   * KB-4: of the synced blocks a page newly shows, those the actor may
   * reference (pages-worker's `syncedReferenceCheck`). A reference the page
   * already held is kept without asking; without this option, a new one is
   * not recorded (the block then shows "No access" to everyone).
   */
  syncedReferences?: ((syncedIds: Uuid[]) => Promise<Set<string>>) | undefined;
  /**
   * KB-7: told, after the merge is stored, when the actor's reminders on the
   * page may have changed (the document holds one of theirs, or held one), so
   * the workspace scheduler can set its next alarm.
   */
  onReminders?: (() => void) | undefined;
  /**
   * KC-9: given the people this merge newly mentions, answers those who get
   * an inbox item (not the actor; able to read the page). Without it no
   * mention items are written.
   */
  mentionRecipients?: ((userIds: string[]) => Promise<string[]>) | undefined;
  /**
   * KC-10: told, after the merge is stored, the mention items its batch
   * really wrote, with the page's title and each block's text, for email.
   */
  onMentionItems?:
    | ((written: {
        items: Array<{ id: string; userId: string; blockId: string }>;
        blockText: Map<string, string>;
      }) => void)
    | undefined;
}

/**
 * The lowest editor schema version that can hold this content without loss:
 * 10 once a page holds a piece (KQ-2), 9 once a page holds a date mention (KB-7), 8 once it holds a button (KB-6), 7 once it holds an embed (KB-5), 6 once it holds a synced block (KB-4), 5 once a page holds a block or inline equation (KB-3), 4 once it holds
 * columns or a table of contents (KB-2), 3 once it holds
 * an inline database (KD-10), 2 once a block mentions a
 * person (KC-8, the `mention` inline type), else 1. A write that names no version of its own (an agent, Enhance, a restore,
 * the seed) records this, so a page rises to version 2 only when it holds
 * something a version-1 app would delete; an app's own save records the app's
 * version, as KB-1 decided.
 */
export function requiredSchemaVersion(blocks: readonly BlockRow[]): number {
  if (blocks.some((b) => b.type === "piece")) return 10;
  if (blocks.some((b) => typeof b.props?.dateMentions === "number" && b.props.dateMentions > 0)) return 9;
  if (blocks.some((b) => b.type === "button")) return 8;
  if (blocks.some((b) => b.type === "embed")) return 7;
  if (blocks.some((b) => b.type === "syncedBlock")) return 6;
  if (blocks.some((b) => b.type === "equation" || (typeof b.props?.inlineEquations === "number" && b.props.inlineEquations > 0))) return 5;
  if (blocks.some((b) => b.type === "columnList" || b.type === "column" || b.type === "tableOfContents")) return 4;
  if (blocks.some((b) => b.type === "database")) return 3;
  return blocks.some((b) => Array.isArray(b.props?.mentions) && b.props.mentions.length > 0) ? 2 : 1;
}

/** At most this many people are told of new mentions by one merge. */
const MAX_MENTION_RECIPIENTS = 50;

/**
 * KC-9: the (block, person) mentions in `blocks` that kp_mentions does not
 * hold yet, for the people `recipients` keeps, as inbox items. The batch
 * checks "new" and "once a day" again, atomically; this read only spares
 * asking about people who were mentioned already.
 */
async function newMentionItems(
  repo: PagesRepository,
  orgId: Uuid,
  pageId: Uuid,
  blocks: readonly BlockRow[],
  recipients: (userIds: string[]) => Promise<string[]>,
): Promise<Array<{ id: string; userId: string; blockId: string }>> {
  const after: Array<{ blockId: string; userId: string }> = [];
  for (const block of blocks) {
    const ids = block.props?.mentions;
    if (!Array.isArray(ids)) continue;
    for (const id of ids) if (typeof id === "string" && /^usr_[0-9a-f]{32}$/.test(id)) after.push({ blockId: block.id, userId: id });
  }
  if (after.length === 0) return [];
  const stored = await repo.listUserMentions(orgId, pageId);
  if (!stored.ok) return [];
  const before = new Set(stored.value.map((m) => `${m.blockId} ${m.userId}`));
  const fresh = after.filter((m) => !before.has(`${m.blockId} ${m.userId}`));
  if (fresh.length === 0) return [];
  const people = [...new Set(fresh.map((m) => m.userId))].slice(0, MAX_MENTION_RECIPIENTS);
  let allowed: Set<string>;
  try {
    allowed = new Set(await recipients(people));
  } catch {
    return [];
  }
  // One item per person per merge, on the first block that newly mentions them.
  const items: Array<{ id: string; userId: string; blockId: string }> = [];
  const seen = new Set<string>();
  for (const m of fresh) {
    if (!allowed.has(m.userId) || seen.has(m.userId)) continue;
    seen.add(m.userId);
    items.push({ id: crypto.randomUUID(), userId: m.userId, blockId: m.blockId });
  }
  return items;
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
export function projectState(editor: DocEditor, state: Uint8Array): BlockRow[] {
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
/** KB-7: every reminder in a projection, with the block it is in. */
export function pageReminders(blocks: readonly BlockRow[]): Array<{ id: string; userId: string; dueAt: string; blockId: string }> {
  const out: Array<{ id: string; userId: string; dueAt: string; blockId: string }> = [];
  for (const b of blocks) {
    const list = b.props?.reminders;
    if (!Array.isArray(list)) continue;
    for (const r of list as Array<{ id?: unknown; userId?: unknown; dueAt?: unknown }>) {
      if (typeof r.id === "string" && typeof r.userId === "string" && typeof r.dueAt === "string" && !out.some((x) => x.id === r.id)) {
        out.push({ id: r.id, userId: r.userId, dueAt: r.dueAt, blockId: b.id });
      }
    }
  }
  return out;
}

/** Whether a stored document's bytes mention a reminder at all (a cheap check before waking the scheduler). */
function hadReminders(state: Uint8Array): boolean {
  // "rem_" in the encoded props; a false positive only wakes the scheduler.
  for (let i = 0; i + 3 < state.length; i++) {
    if (state[i] === 0x72 && state[i + 1] === 0x65 && state[i + 2] === 0x6d && state[i + 3] === 0x5f) return true;
  }
  return false;
}

/** The synced id a `syncedBlock` row names, as a UUID, or null for an empty or malformed one. */
export function syncedIdOf(block: BlockRow): Uuid | null {
  const raw = block.props?.syncedId;
  return typeof raw === "string" && raw.length > 0 ? (uuidFromPublicId(raw, "syn") as Uuid | null) : null;
}

/**
 * The references a page's projection makes to synced blocks, for
 * kp_synced_refs. A reference the page already holds is kept. A NEW one is
 * recorded only when its syncedBlock is new in this merge (its block id and
 * synced id were not in the stored projection) and the merging actor may
 * read the synced block. A syncedBlock that was already in the page without
 * a reference was refused before, when whoever added it could not read it:
 * it stays refused, so a later save by someone who can read it does not
 * launder it into access for the page's readers (KB-4 review). Null when
 * the stored state cannot be read.
 */
async function pageSyncedRefs(
  db: SqlExecutor,
  orgId: Uuid,
  pageId: Uuid,
  blocks: readonly BlockRow[],
  allowNew: MergeOptions["syncedReferences"],
): Promise<SyncedRef[] | null> {
  const wanted: Array<SyncedRef & { pair: string }> = [];
  for (const b of blocks) {
    if (b.type !== "syncedBlock") continue;
    const syncedId = syncedIdOf(b);
    if (syncedId) wanted.push({ syncedId, blockId: b.id, pair: `${b.id}|${String(b.props?.syncedId ?? "")}` });
  }
  if (wanted.length === 0) return [];
  const repo = createSyncedRepository(db);
  const [held, before] = await Promise.all([repo.refsOfPage(orgId, pageId), repo.syncedBlocksInProjection(orgId, pageId)]);
  if (!held.ok || !before.ok) return null;
  const known = new Set<string>(held.value);
  const fresh = [...new Set(wanted.filter((r) => !known.has(r.syncedId) && !before.value.has(r.pair)).map((r) => r.syncedId))];
  const allowed = fresh.length > 0 && allowNew ? await allowNew(fresh) : new Set<string>();
  return wanted
    .filter((r) => known.has(r.syncedId) || (!before.value.has(r.pair) && allowed.has(r.syncedId)))
    .map(({ syncedId, blockId }) => ({ syncedId, blockId }));
}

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
    if (options.expectedSeq !== undefined && stored.value.seq !== options.expectedSeq) {
      return { ok: false, error: "conflict" };
    }
    if (stored.value.page.trashedAt) return { ok: false, error: "page_in_trash" };
    // Before anything is applied: an app older than the document must not
    // write to it, nor even pull through the save route (it is told to stop).
    if (input.clientSchemaVersion !== undefined && input.clientSchemaVersion < stored.value.schemaVersion) {
      return { ok: false, error: "schema_too_new", schemaVersion: stored.value.schemaVersion };
    }

    const doc = docFromState(stored.value.stateB64);
    if (!doc) return { ok: false, error: "internal" };

    const before = Y.encodeStateAsUpdate(doc);
    const beforeVector = Y.encodeStateVector(doc);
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
      return { ok: true, value: { seq: stored.value.seq, update: diff, versionId: null } };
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
    const via = isAgentConnection ? undefined : input.actor.via;
    const effectiveActor = input.actor.agentConnectionId ?? input.actor.subjectId;
    const effectiveType = isAgentConnection ? "agent" : input.actor.subjectType;
    let version: SaveDocVersionInput | null = null;
    if (!options.skipVersion) {
      const restore = options.versionReason === "restore";
      if (isAgentConnection || via !== undefined || restore) {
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
        version = {
          id: crypto.randomUUID() as Uuid,
          reason: restore ? "restore" : "agent",
          keep,
          ...(beforeVersion ? { beforeVersion } : {}),
          ...(via !== undefined ? { via } : {}),
        };
      } else {
        version =
          input.actor.subjectType !== "user"
            ? { id: crypto.randomUUID() as Uuid, reason: "agent", keep }
            : options.checkpoint
              ? // KC-13: a save the person asked for (Cmd-S): its own checkpoint, unless nothing changed.
                { id: crypto.randomUUID() as Uuid, reason: "manual", unlessSameAsNewest: true, keep }
              : // KC-13: every autosave counts: it moves the person's current checkpoint forward, or starts one after a pause.
                { id: crypto.randomUUID() as Uuid, reason: "autosave", continueWithin: new Date(now.getTime() - PAGE_VERSION_PAUSE_MS), keep };
      }
    }

    // KB-4: the synced blocks the page shows, for kp_synced_refs.
    const syncedRefs = await pageSyncedRefs(db, input.orgId, input.pageId, blocks, options.syncedReferences);
    if (!syncedRefs) return { ok: false, error: "internal" };

    // KB-7: every reminder in the document, for kp_reminders.
    const reminders = pageReminders(blocks);

    const mentionInbox = options.mentionRecipients
      ? await newMentionItems(repo, input.orgId, input.pageId, blocks, options.mentionRecipients)
      : [];

    const saved = await repo.saveDoc({
      orgId: input.orgId,
      pageId: input.pageId,
      expectedSeq: stored.value.seq,
      ...(mentionInbox.length > 0 ? { mentionInbox } : {}),
      syncedRefs,
      reminders,
      stateB64: bytesToBase64(after),
      blocks,
      actor: effectiveActor,
      actorType: effectiveType,
      now,
      version,
      schemaVersion: Math.max(input.clientSchemaVersion ?? 1, requiredSchemaVersion(blocks)),
    });
    if (saved.ok) {
      // A version with no `unlessNewerThan` is always inserted with the batch.
      const versionId = version && !version.unlessNewerThan && !version.continueWithin && !version.unlessSameAsNewest ? version.id : null;
      if (options.onApplied) {
        try {
          options.onApplied(Y.encodeStateAsUpdate(doc, beforeVector));
        } catch {
          // Telling a room is never a reason for a stored merge to fail.
        }
      }
      if (options.onReminders && (reminders.length > 0 || hadReminders(before))) {
        try {
          options.onReminders();
        } catch {
          // The scheduler also wakes at the next merge; never a reason to fail this one.
        }
      }
      const written = saved.value.mentionItems ?? [];
      if (options.onMentionItems && written.length > 0) {
        try {
          options.onMentionItems({
            items: written,
            blockText: new Map(blocks.map((b) => [b.id, b.text])),
          });
        } catch {
          // An email is never a reason for a stored merge to fail.
        }
      }
      return { ok: true, value: { seq: saved.value.seq, update: diff, versionId, beforeVersionId: saved.value.beforeVersionId ?? null } };
    }
    if (saved.error.kind === "too_large") return { ok: false, error: "doc_too_large" };
    if (saved.error.kind !== "conflict") return { ok: false, error: "internal" };
    // Lost the race (or the page was trashed meanwhile): read again and redo.
  }

  return { ok: false, error: "conflict" };
}

// ── Synced documents (KB-4) ──────────────────────────────────

export interface MergeSyncedInput {
  orgId: Uuid;
  syncedId: Uuid;
  update: Uint8Array;
  stateVector?: Uint8Array | undefined;
  actor: MergeActor;
  /** As for a page (KB-1): an app older than the document may not write it. */
  clientSchemaVersion?: number | undefined;
}

/**
 * Merge an update into a synced block's document: the same rules as
 * `mergeUpdate` (an optimistic seq, the projection in the same batch, the
 * schema guard), with the existence check against kp_synced_blocks instead
 * of kp_pages, a version at most every ten minutes, and nothing a page has
 * (mentions, search, links, references). Access is the caller's to check.
 */
export async function mergeSyncedUpdate(
  db: SqlExecutor,
  input: MergeSyncedInput,
  options: Pick<MergeOptions, "now"> = {},
): Promise<MergeResult<MergedDoc>> {
  if (input.update.length > PAGE_DOC_MAX_BYTES) return { ok: false, error: "doc_too_large" };
  const synced = createSyncedRepository(db);
  const clock = options.now ?? (() => new Date());

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const stored = await synced.getDoc(input.orgId, input.syncedId);
    if (!stored.ok) return { ok: false, error: stored.error.kind === "not_found" ? "not_found" : "internal" };
    if (input.clientSchemaVersion !== undefined && input.clientSchemaVersion < stored.value.schemaVersion) {
      return { ok: false, error: "schema_too_new", schemaVersion: stored.value.schemaVersion };
    }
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
    if (sameBytes(before, after)) return { ok: true, value: { seq: stored.value.seq, update: diff, versionId: null } };
    if (after.length > PAGE_DOC_MAX_BYTES) return { ok: false, error: "doc_too_large" };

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
      return { ok: false, error: "invalid_update" };
    }
    const isAgent = Boolean(input.actor.agentConnectionId);
    const saved = await synced.saveDoc({
      orgId: input.orgId,
      syncedId: input.syncedId,
      expectedSeq: stored.value.seq,
      stateB64: bytesToBase64(after),
      blocks,
      actor: input.actor.agentConnectionId ?? input.actor.subjectId,
      actorType: isAgent ? "agent" : input.actor.subjectType,
      now: clock(),
      schemaVersion: Math.max(input.clientSchemaVersion ?? 1, requiredSchemaVersion(blocks)),
    });
    if (saved.ok) return { ok: true, value: { seq: saved.value.seq, update: diff, versionId: null } };
    if (saved.error.kind === "too_large") return { ok: false, error: "doc_too_large" };
    if (saved.error.kind !== "conflict") return { ok: false, error: "internal" };
  }
  return { ok: false, error: "conflict" };
}

/**
 * A synced block's first document: the given blocks, or one empty
 * paragraph when there are none. Written by the create
 * route before it answers, so every reader starts from the same root.
 */
export async function firstSyncedUpdate(blocks: PageBlockInput[]): Promise<Uint8Array> {
  const editor = await getEditor();
  // Only the create route writes it, before anyone can read the document, so
  // (unlike a page's seed) it need not be the same bytes everywhere.
  const doc = new Y.Doc();
  editor.blocksToYXmlFragment(blocks.length > 0 ? blocks : [{ type: "paragraph" }], doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  return Y.encodeStateAsUpdate(doc);
}

/** A synced document's state and seq (no copy is converted: see the module comment). */
export async function loadSyncedDoc(
  db: SqlExecutor,
  input: { orgId: Uuid; syncedId: Uuid },
): Promise<MergeResult<{ state: Uint8Array; seq: number; schemaVersion: number }>> {
  const stored = await createSyncedRepository(db).getDoc(input.orgId, input.syncedId);
  if (!stored.ok) return { ok: false, error: stored.error.kind === "not_found" ? "not_found" : "internal" };
  const doc = docFromState(stored.value.stateB64);
  if (!doc) return { ok: false, error: "internal" };
  return { ok: true, value: { state: Y.encodeStateAsUpdate(doc), seq: stored.value.seq, schemaVersion: stored.value.schemaVersion } };
}

/** A synced document as BlockNote blocks, read from a copy (for get_page). */
export async function readSyncedBlocks(
  db: SqlExecutor,
  input: { orgId: Uuid; syncedId: Uuid },
): Promise<MergeResult<unknown[]>> {
  const loaded = await loadSyncedDoc(db, input);
  if (!loaded.ok) return loaded;
  if (loaded.value.seq === 0) return { ok: true, value: [] };
  try {
    const editor = await getEditor();
    const copy = new Y.Doc();
    Y.applyUpdate(copy, loaded.value.state);
    return { ok: true, value: editor.yXmlFragmentToBlocks(copy.getXmlFragment(PAGE_DOC_FRAGMENT)) };
  } catch {
    return { ok: false, error: "internal" };
  }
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
 * THE SEED IS DETERMINISTIC (KN-1): `seedUpdateForPage` in `@saas/blocks/seed`
 * makes the same bytes for a page wherever it runs — here, and in a browser
 * that created the page offline. Two seeds of one page are then one Yjs
 * insert, and merging them leaves one root paragraph. Pages seeded before
 * KN-1 keep their random seeds; nothing is migrated.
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
    update = await buildSeedUpdate(input.pageId);
  } catch {
    return { ok: false, error: "internal" };
  }
  return mergeUpdate(db, { ...input, update }, { ...options, skipVersion: true });
}

/**
 * The deterministic seed of a page (see `seedDoc`). Loaded lazily, like the
 * editor, and after it: the two share BlockNote's module graph, and Jest's ESM
 * linker races when both load at once (docs/keeper/STATE.md §7).
 */
async function buildSeedUpdate(pageId: Uuid): Promise<Uint8Array> {
  await getEditor();
  const { seedUpdateForPage } = await import("@saas/blocks/seed");
  return seedUpdateForPage(pagePublicId(pageId));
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
      state = await buildSeedUpdate(input.pageId);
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
      // The seed is one empty paragraph: any version reads it.
      schemaVersion: requiredSchemaVersion(blocks),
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
): Promise<MergeResult<{ state: Uint8Array; seq: number; trashed: boolean; schemaVersion: number }>> {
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
    value: {
      state,
      seq: stored.value.seq,
      trashed: stored.value.page.trashedAt !== null,
      schemaVersion: stored.value.schemaVersion,
    },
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

/**
 * Finds a `<blockContainer id="blockId">` anywhere in the document's nested
 * `<blockGroup>` tree, returning its parent group, index, and container node.
 */
function findBlockContainer(
  group: Y.XmlElement,
  blockId: string,
): { parentGroup: Y.XmlElement; index: number; container: Y.XmlElement } | null {
  const children = group.toArray();
  for (let i = 0; i < children.length; i++) {
    const node = children[i];
    if (!(node instanceof Y.XmlElement) || node.nodeName !== "blockContainer") continue;
    if (node.getAttribute("id") === blockId) {
      return { parentGroup: group, index: i, container: node };
    }
    for (const sub of node.toArray()) {
      if (sub instanceof Y.XmlElement && sub.nodeName === "blockGroup") {
        const found = findBlockContainer(sub, blockId);
        if (found) return found;
      }
    }
  }
  return null;
}

/**
 * Reads a page's document as BlockNote JSON blocks from a throwaway copy of the
 * stored Yjs state. Never writes or mutates the stored document.
 */
export async function readPageContent(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid },
  options: Pick<MergeOptions, "repo"> = {},
): Promise<MergeResult<{ blocks: unknown[]; seq: number }>> {
  const loaded = await loadDoc(db, input, options);
  if (!loaded.ok) return loaded;
  if (loaded.value.seq === 0) {
    return { ok: true, value: { blocks: [], seq: 0 } };
  }
  let editor: DocEditor;
  try {
    editor = await getEditor();
  } catch {
    return { ok: false, error: "internal" };
  }
  try {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, loaded.value.state);
    const blocks = editor.yXmlFragmentToBlocks(copy.getXmlFragment(PAGE_DOC_FRAGMENT));
    return { ok: true, value: { blocks, seq: loaded.value.seq } };
  } catch {
    return { ok: false, error: "internal" };
  }
}

/**
 * Appends `blocks` at the end of the page or immediately after `afterBlockId`,
 * touching only the inserted nodes and merging through `mergeUpdate`.
 *
 * With `replaceBlockIds` (KG-4, Enhance run again), the blocks go where the
 * first of those blocks still on the page is, and those blocks are removed in
 * the same merge; when none of them is on the page any more, this is a plain
 * append (`afterBlockId`, or the end).
 */
export async function appendBlocks(
  db: SqlExecutor,
  input: {
    orgId: Uuid;
    pageId: Uuid;
    blocks: PageBlockInput[];
    afterBlockId?: string | undefined;
    replaceBlockIds?: string[] | undefined;
    actor: MergeActor;
  },
  options: MergeOptions = {},
): Promise<MergeResult<{ seq: number; blockIds: string[]; versionId: string | null; beforeVersionId?: string | null }>> {
  let loaded = await loadDoc(db, input, options);
  if (!loaded.ok) return loaded;
  if (loaded.value.trashed) return { ok: false, error: "page_in_trash" };
  if (options.expectedSeq !== undefined && loaded.value.seq !== options.expectedSeq) return { ok: false, error: "conflict" };
  if (input.blocks.length === 0) {
    return { ok: true, value: { seq: loaded.value.seq, blockIds: [], versionId: null } };
  }

  // Never create a root `<blockGroup>` inside appendBlocks: if the page is
  // unseeded (seq === 0), seed it atomically first so concurrent writers share
  // a single root.
  if (loaded.value.seq === 0) {
    if (input.afterBlockId !== undefined) return { ok: false, error: "block_not_found" };
    const seeded = await ensureSeeded(
      db,
      { orgId: input.orgId, pageId: input.pageId, actor: input.actor },
      options,
    );
    if (!seeded.ok) return seeded;
    loaded = await loadDoc(db, input, options);
    if (!loaded.ok) return loaded;
    if (loaded.value.trashed) return { ok: false, error: "page_in_trash" };
    // Written for a page with no document yet: the seed is all it has now.
    if (options.expectedSeq !== undefined) {
      if (loaded.value.seq !== 1) return { ok: false, error: "conflict" };
      options = { ...options, expectedSeq: 1 };
    }
  }

  let editor: DocEditor;
  try {
    editor = await getEditor();
  } catch {
    return { ok: false, error: "internal" };
  }

  const doc = new Y.Doc();
  if (loaded.value.seq > 0) Y.applyUpdate(doc, loaded.value.state);
  const baseline = Y.encodeStateVector(doc);

  let built: Y.XmlElement | null;
  let scratch: Y.XmlFragment;
  try {
    scratch = editor.blocksToYXmlFragment(input.blocks, new Y.Doc().getXmlFragment(PAGE_DOC_FRAGMENT));
    built = rootBlockGroup(scratch);
    if (!built) return { ok: false, error: "invalid_update" };
  } catch {
    return { ok: false, error: "invalid_update" };
  }

  const blockIds: string[] = [];
  for (const node of built.toArray()) {
    if (node instanceof Y.XmlElement && node.nodeName === "blockContainer") {
      const id = node.getAttribute("id");
      if (typeof id === "string") blockIds.push(id);
    }
  }

  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  const replaceIds = input.replaceBlockIds ?? [];
  const replaceRoot = replaceIds.length > 0 ? rootBlockGroup(fragment) : null;
  const firstReplaced = replaceRoot
    ? replaceIds.map((id) => findBlockContainer(replaceRoot, id)).find((found) => found !== null) ?? null
    : null;
  if (replaceRoot && firstReplaced) {
    // KG-4: the new blocks take the place of the first replaced block still on
    // the page, and every replaced block still there is removed, in the one
    // transaction, so the page gets one version for the whole replacement.
    // Ids no longer on the page are skipped.
    doc.transact(() => {
      firstReplaced.parentGroup.insert(firstReplaced.index, built!.toArray().map(cloneXmlNode));
      for (const id of replaceIds) {
        const found = findBlockContainer(replaceRoot, id);
        if (found) found.parentGroup.delete(found.index, 1);
      }
    });
  } else if (input.afterBlockId !== undefined) {
    const root = rootBlockGroup(fragment);
    if (!root) return { ok: false, error: "block_not_found" };
    const found = findBlockContainer(root, input.afterBlockId);
    if (!found) return { ok: false, error: "block_not_found" };
    doc.transact(() => {
      found.parentGroup.insert(found.index + 1, built!.toArray().map(cloneXmlNode));
    });
  } else {
    try {
      doc.transact(() => {
        if (fragment.length === 0) {
          fragment.insert(0, scratch.toArray().map(cloneXmlNode));
          return;
        }
        const root = rootBlockGroup(fragment);
        if (!root) throw new UnreadableDocumentError("The page document has no block group");
        root.insert(root.length, built!.toArray().map(cloneXmlNode));
      });
    } catch {
      return { ok: false, error: "internal" };
    }
  }

  const update = Y.encodeStateAsUpdate(doc, baseline);
  const merged = await mergeUpdate(
    db,
    { orgId: input.orgId, pageId: input.pageId, update, actor: input.actor },
    options,
  );
  if (!merged.ok) return merged;
  return { ok: true, value: { seq: merged.value.seq, blockIds, versionId: merged.value.versionId, beforeVersionId: merged.value.beforeVersionId ?? null } };
}

/**
 * Replaces a single block's content node and type (keeping its existing
 * children unless `input.block.children` is provided), leaving every other
 * block — including unknown block types — byte-identical, and merges through
 * `mergeUpdate`.
 */
export async function replaceBlock(
  db: SqlExecutor,
  input: {
    orgId: Uuid;
    pageId: Uuid;
    blockId: string;
    block: PageBlockInput;
    actor: MergeActor;
    /** Only while the page is as it was at this seq; else `conflict`. */
    atSeq?: number;
  },
  options: MergeOptions = {},
): Promise<MergeResult<{ seq: number }>> {
  let editor: DocEditor;
  try {
    editor = await getEditor();
  } catch {
    return { ok: false, error: "internal" };
  }

  let replacementContainer: Y.XmlElement;
  try {
    const scratch = editor.blocksToYXmlFragment(
      [{ ...input.block, id: input.blockId }],
      new Y.Doc().getXmlFragment(PAGE_DOC_FRAGMENT),
    );
    const built = rootBlockGroup(scratch);
    const first = built?.get(0);
    if (!(first instanceof Y.XmlElement) || first.nodeName !== "blockContainer") {
      return { ok: false, error: "invalid_update" };
    }
    replacementContainer = first;
  } catch {
    return { ok: false, error: "invalid_update" };
  }

  const newChildren = replacementContainer.toArray();
  const newContent = newChildren[0];
  if (!newContent) return { ok: false, error: "invalid_update" };
  const newNestedGroup =
    newChildren[1] instanceof Y.XmlElement && newChildren[1].nodeName === "blockGroup"
      ? newChildren[1]
      : null;

  // Retry on seq conflict so two concurrent replacements on the same block
  // never stack two content nodes into one <blockContainer>, and a concurrent
  // delete cleanly answers `block_not_found`.
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const loaded = await loadDoc(db, input, options);
    if (!loaded.ok) return loaded;
    if (loaded.value.trashed) return { ok: false, error: "page_in_trash" };
    if (loaded.value.seq === 0) return { ok: false, error: "block_not_found" };
    if (input.atSeq !== undefined && loaded.value.seq !== input.atSeq) return { ok: false, error: "conflict" };

    const doc = new Y.Doc();
    Y.applyUpdate(doc, loaded.value.state);
    const baseline = Y.encodeStateVector(doc);

    const root = rootBlockGroup(doc.getXmlFragment(PAGE_DOC_FRAGMENT));
    if (!root) return { ok: false, error: "block_not_found" };
    const found = findBlockContainer(root, input.blockId);
    if (!found) return { ok: false, error: "block_not_found" };

    doc.transact(() => {
      const container = found.container;
      const existingAttrs = container.getAttributes() as Record<string, unknown>;
      const nextAttrs = replacementContainer.getAttributes() as Record<string, unknown>;
      for (const key of Object.keys(existingAttrs)) {
        if (key !== "id" && !Object.hasOwn(nextAttrs, key)) {
          container.removeAttribute(key);
        }
      }
      for (const [key, val] of Object.entries(nextAttrs)) {
        if (key !== "id" && val !== undefined) {
          container.setAttribute(key, val as string);
        }
      }

      if (container.length > 0) {
        container.delete(0, 1);
      }
      container.insert(0, [cloneXmlNode(newContent)]);

      if (input.block.children !== undefined) {
        while (container.length > 1) {
          container.delete(1, 1);
        }
        if (newNestedGroup) {
          container.insert(1, [cloneXmlNode(newNestedGroup)]);
        }
      }
    });

    const update = Y.encodeStateAsUpdate(doc, baseline);
    const merged = await mergeUpdate(
      db,
      { orgId: input.orgId, pageId: input.pageId, update, actor: input.actor },
      { ...options, expectedSeq: loaded.value.seq },
    );
    if (merged.ok) return { ok: true, value: { seq: merged.value.seq } };
    if (merged.error !== "conflict") return merged;
  }

  return { ok: false, error: "conflict" };
}

/**
 * Deletes a single block container (and its nested children), leaving every
 * other block untouched, and merges through `mergeUpdate`.
 */
export async function deleteBlock(
  db: SqlExecutor,
  input: {
    orgId: Uuid;
    pageId: Uuid;
    blockId: string;
    actor: MergeActor;
  },
  options: MergeOptions = {},
): Promise<MergeResult<{ seq: number }>> {
  const loaded = await loadDoc(db, input, options);
  if (!loaded.ok) return loaded;
  if (loaded.value.trashed) return { ok: false, error: "page_in_trash" };
  if (loaded.value.seq === 0) return { ok: false, error: "block_not_found" };

  const doc = new Y.Doc();
  Y.applyUpdate(doc, loaded.value.state);
  const baseline = Y.encodeStateVector(doc);

  const root = rootBlockGroup(doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  if (!root) return { ok: false, error: "block_not_found" };
  const found = findBlockContainer(root, input.blockId);
  if (!found) return { ok: false, error: "block_not_found" };

  doc.transact(() => {
    found.parentGroup.delete(found.index, 1);
  });

  const update = Y.encodeStateAsUpdate(doc, baseline);
  const merged = await mergeUpdate(
    db,
    { orgId: input.orgId, pageId: input.pageId, update, actor: input.actor },
    options,
  );
  if (!merged.ok) return merged;
  return { ok: true, value: { seq: merged.value.seq } };
}

/**
 * KY-2: take every picture that shows one of these addresses out of the page,
 * in one merge. What is nested under one stays, and so does the column one
 * stood alone in: an empty paragraph takes its place there. Null `seq`: the
 * page shows none.
 *
 * Which of the two it is depends on what stands beside it, so it is written
 * only over the document it was read from, and read again when that changed:
 * else two at once leave a column empty, or two contents in one block, and the
 * reader drops what holds them. `settle`: have what people typed saved first;
 * false when that is not known.
 */
export async function takePicturesOut(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid; urls: ReadonlySet<string>; actor: MergeActor; settle?: () => Promise<boolean> },
  options: MergeOptions = {},
): Promise<MergeResult<{ seq: number | null }>> {
  let settled = input.settle === undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const loaded = await loadDoc(db, input, options);
    if (!loaded.ok) return loaded;
    if (loaded.value.trashed) return { ok: false, error: "page_in_trash" };
    if (loaded.value.seq === 0) return { ok: true, value: { seq: null } };
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, loaded.value.state);
    } catch {
      return { ok: false, error: "invalid_update" };
    }
    const baseline = Y.encodeStateVector(doc);

    const found: Y.XmlElement[] = [];
    const look = (node: Y.XmlElement | Y.XmlFragment) => {
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.nodeName === "image" && input.urls.has(String(child.getAttribute("url") ?? ""))) found.push(child);
        else look(child);
      }
    };
    look(doc.getXmlFragment(PAGE_DOC_FRAGMENT));
    if (found.length === 0) return { ok: true, value: { seq: null } };
    if (!settled) {
      if (!(await input.settle!())) return { ok: false, error: "conflict" };
      settled = true;
      attempt -= 1;
      continue;
    }

    doc.transact(() => {
      for (const image of found) {
        const container = image.parent as Y.XmlElement;
        const group = container.parent as Y.XmlElement;
        if (container.length > 1 || group.length === 1) {
          container.delete(container.toArray().indexOf(image), 1);
          container.insert(0, [new Y.XmlElement("paragraph")]);
        } else {
          group.delete(group.toArray().indexOf(container), 1);
        }
      }
    });
    const merged = await mergeUpdate(
      db,
      { orgId: input.orgId, pageId: input.pageId, update: Y.encodeStateAsUpdate(doc, baseline), actor: input.actor },
      { ...options, expectedSeq: loaded.value.seq },
    );
    if (merged.ok) return { ok: true, value: { seq: merged.value.seq } };
    if (merged.error !== "conflict") return merged;
  }
  return { ok: false, error: "conflict" };
}

function idsIn(blocks: readonly unknown[], into: Set<string> = new Set()): Set<string> {
  for (const block of blocks as Array<{ id?: unknown; children?: unknown[] }>) {
    if (typeof block.id === "string") into.add(block.id);
    if (Array.isArray(block.children)) idsIn(block.children, into);
  }
  return into;
}

/**
 * KC-4 (keeper-collab design §4): make the page that version's content.
 *
 * Built on throwaway copies: the version's blocks are read from a copy of its
 * state, and written into a copy of the current document with the editor's
 * minimal-change write, so blocks that did not change keep their identity
 * (and an open room or tab merges the result without churn). The difference
 * is merged like any other write, with reason `restore`: the merge always
 * writes a restore version and keeps the state just before it, so a restore
 * can be undone by restoring that one. A restore to what the page already
 * holds changes nothing and writes no version.
 */
export async function restoreVersion(
  db: SqlExecutor,
  input: { orgId: Uuid; pageId: Uuid; versionState: Uint8Array; actor: MergeActor },
  options: MergeOptions = {},
): Promise<MergeResult<{ seq: number; versionId: string | null }>> {
  let editor: DocEditor;
  try {
    editor = await getEditor();
  } catch {
    return { ok: false, error: "internal" };
  }
  let blocks: unknown[];
  try {
    const version = new Y.Doc();
    Y.applyUpdate(version, input.versionState);
    blocks = editor.yXmlFragmentToBlocks(version.getXmlFragment(PAGE_DOC_FRAGMENT));
  } catch {
    return { ok: false, error: "internal" };
  }

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const loaded = await loadDoc(db, input, options);
    if (!loaded.ok) return loaded;
    if (loaded.value.trashed) return { ok: false, error: "page_in_trash" };
    if (options.expectedSeq !== undefined && loaded.value.seq !== options.expectedSeq) return { ok: false, error: "conflict" };
    const current = new Y.Doc();
    Y.applyUpdate(current, loaded.value.state);
    const baseline = Y.encodeStateVector(current);
    try {
      if (options.commented?.size) {
        const kept = idsIn(blocks);
        const lost = [...idsIn(editor.yXmlFragmentToBlocks(current.getXmlFragment(PAGE_DOC_FRAGMENT)))].some((id) => options.commented!.has(id) && !kept.has(id));
        if (lost) return { ok: false, error: "conflict" };
      }
      editor.blocksToYXmlFragment(blocks, current.getXmlFragment(PAGE_DOC_FRAGMENT));
    } catch {
      return { ok: false, error: "internal" };
    }
    const update = Y.encodeStateAsUpdate(current, baseline);
    const merged = await mergeUpdate(
      db,
      { orgId: input.orgId, pageId: input.pageId, update, actor: input.actor },
      { ...options, versionReason: "restore", expectedSeq: loaded.value.seq },
    );
    if (merged.ok) return { ok: true, value: { seq: merged.value.seq, versionId: merged.value.versionId } };
    if (merged.error !== "conflict") return merged;
  }
  return { ok: false, error: "conflict" };
}
