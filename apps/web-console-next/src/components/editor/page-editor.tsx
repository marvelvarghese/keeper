"use client";

import "@blocknote/mantine/style.css";
import "katex/dist/katex.min.css";
import "./editor.css";

import * as React from "react";
import * as Y from "yjs";
import { PROMPT_ALIASES, PROMPT_GROUP, promptGroups, promptsFirst } from "@/lib/chat/prompts";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { Awareness } from "y-protocols/awareness";
import { useTheme } from "next-themes";
import { Bookmark, CalendarDays, Columns2, Columns3, FileText, GitFork, ListTree, MessageCircle, MessageSquareQuote, MonitorPlay, MousePointerClick, Radical, RefreshCcw, Sigma, Table2, Workflow } from "lucide-react";
import { filterSuggestionItems, type BlockNoteEditor } from "@blocknote/core";
import { insertOrUpdateBlockForSlashMenu } from "@blocknote/core/extensions";
import { withCollaboration } from "@blocknote/core/yjs";
import { syntaxHighlighter } from "@blocknote/code-block";
import { BlockNoteView } from "@blocknote/mantine";
import { insertColumnList, multiColumnDropCursor } from "@blocknote/xl-multi-column";
import {
  BlockColorsItem,
  DragHandleMenu,
  getDefaultReactSlashMenuItems,
  RemoveBlockItem,
  SideMenu,
  SideMenuController,
  SuggestionMenuController,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from "@blocknote/react";
import type { PublicChatPrompt } from "@saas/contracts/chat";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { type DocSyncStatus, type ReadOnlyReason } from "@/lib/doc-sync";
import { loadSeededDoc } from "@/lib/doc-seed";
import { awaitPageCreated } from "@/lib/outbox-runtime";
import { noteOpened } from "@/lib/offline-runtime";
import { bindLocalDoc, localDocName, openPageDoc, type LocalDoc } from "@/lib/local-doc";
import { isEmptyParagraphBlock, parseBareHttpUrl } from "@/lib/bookmark";
import { createFileUrlCache, validateUploadSize } from "@/lib/files";
import { blocksHaveText } from "@/lib/meetings/meeting-flow";
import { MERMAID_LANGUAGE, MERMAID_STARTER, mermaidFromPaste } from "@/lib/mermaid";
import { syncedIdFromPaste } from "@/lib/synced";
import { dateFromQuery, formatMentionDate, isoDay } from "@/lib/date-mention";
import { embedFor } from "@saas/blocks/embeds";
import {
  flowchartBlockText,
  flowchartFromBlockText,
  starterFlowchart,
  type FlowchartModel,
} from "@/lib/flowchart";
import { isDocTooNewForApp } from "@/lib/schema-version";
import { useSession } from "@/lib/session";
import { usePlaceHash } from "@/components/app/beside";
import { pageTarget, type BesideAt } from "@/lib/beside";
import { presenceColour, presentPeople, type Present } from "@/lib/room-sync";
import { equationInputRules } from "./equation";
import { DictationControl } from "./dictation";
import { EditorPageContext } from "./editor-page-context";
import { keeperAppSchema } from "./schema";
import { useDocSync } from "./use-doc-sync";
import { CommentMargin, CommentMenuItem, ThreadPopover } from "./block-comments";
import { openCountsByBlock, OPEN_THREAD_EVENT, type OpenThreadDetail } from "@/lib/comments";
import { useComments } from "@/lib/use-comments";
import { parseBlockHash } from "@/lib/use-inbox";
import { useMembers } from "@/lib/use-members";
import { FlowchartBuilder } from "./flowchart-builder";
import { EDIT_FLOWCHART_EVENT, type EditFlowchartDetail } from "./mermaid-preview";

/**
 * The page's block editor: BlockNote bound to the page's Yjs document.
 *
 * The document is opened before the editor is created on it: the device's
 * copy first (y-indexeddb, KN-2), then the server's, merged; with no server,
 * the device's copy alone, and "Not available offline" when the device has
 * none. Nothing is ever created locally (every page is seeded server-side
 * with its one root, and two writers each creating a root would leave two). The
 * schema (./schema.tsx) is built from `@saas/blocks`, the same declarations
 * pages-worker's server editor is built from (KB-1): a block type the browser
 * knows and the server does not would vanish from the projection, and one the
 * server knows and the browser does not would be deleted by y-prosemirror on
 * load. A page written by a newer app than this one (its schema version is
 * higher) opens read-only and is never saved from here.
 *
 * Loaded with next/dynamic from the page screen only, so sign-in and Home do
 * not download it.
 */

export interface PageEditorHandle {
  /** Put the caret at the start of the first block. */
  focusStart: () => void;
  /** Put the caret at the end of the last block: "Write on this page" at a phone's foot. */
  focusEnd: () => void;
  /**
   * Pull the server's copy of the document now (KG-5: after Enhance wrote
   * to the page), so the new blocks show without a reload.
   */
  refresh: () => Promise<void>;
}

export interface PageEditorProps {
  orgId: string;
  pageId: string;
  editable: boolean;
  /** Shown to collaborators (KP3); required by BlockNote's collaboration. */
  userName: string;
  /** The signed-in person: whose device copy the document is kept in (KN-2). */
  userId?: string | undefined;
  onStatus: (status: DocSyncStatus) => void;
  onReadOnly: (reason: ReadOnlyReason) => void;
  /** KV-5: what to upload for a file put on the page; the file itself when absent. */
  prepareUpload?: ((file: File) => Promise<File>) | undefined;
  /** The slash menu's "Page": make a child page; the editor links to it. */
  onCreateSubpage: () => Promise<{ id: string; href: string } | null>;
  /** Called after the link to a new child page is in the document. */
  onSubpageLinked: (href: string) => void;
  /** KL-1: a click on a link to a page of this workspace (`slug`), in the card it was clicked in. */
  slug?: string;
  onOpenPage?: (to: BesideAt, event: { metaKey: boolean; ctrlKey: boolean }) => void;
  /** KD-5: the slash menu's "Database": make a child database; the editor links to it. */
  onCreateDatabase?: () => Promise<{ id: string; href: string } | null>;
  /** KD-10: the slash menu's "Database – inline": make an inline child database; the editor holds it as a block. */
  onCreateInlineDatabase?: () => Promise<{ databaseId: string; viewId: string } | null>;
  /** KH-5: the chat's prompts, asked about this page from the slash menu. None where there is no chat. */
  prompts?: readonly PublicChatPrompt[] | undefined;
  onPrompt?: ((prompt: PublicChatPrompt) => void) | undefined;
  handleRef?: React.Ref<PageEditorHandle>;
  /** Told whether the page holds any text, on load and after each change (KG-5: Enhance). */
  onHasText?: (hasText: boolean) => void;
  /** KC-3: who else is in the page's live room, whenever that changes. */
  onPresence?: (people: Present[]) => void;
  /** KC-7: the person may comment (every role but billing admin, on a page not in the trash). */
  canComment?: boolean;
  /** KB-6: the page's kind and, for a row, its database: what a button's set_values acts on. */
  pageKind?: string;
  databaseId?: string | null;
}

/** Slash menu entries this release does not offer. */
/**
 * KD-10: the inline database block shipped to both schemas first, with this
 * off (KD-D: a tab that does not know the block would delete it on load);
 * it is on from the deploy after (#129 first, this second).
 */
export const INLINE_DATABASE_IN_SLASH_MENU = true;

/**
 * KB-2: columns and the table of contents ship to both schemas first, with
 * their slash items off (a tab that does not know a block deletes it on
 * load); the deploy after turns them on.
 */
export const COLUMNS_AND_CONTENTS_IN_SLASH_MENU = true;

/**
 * KB-3: equations ship to both schemas first, with their slash items and
 * typing shortcuts ($$, $…$) off; the deploy after turns them on.
 */
export const EQUATIONS_IN_SLASH_MENU = true;

/**
 * KB-4: synced blocks ship to both schemas first, with "Synced block" and
 * pasting a copied one off; the deploy after turns them on.
 */
export const SYNCED_BLOCKS_IN_SLASH_MENU = true;

/**
 * KB-5: embeds ship to both schemas first, with "Embed" in the slash menu and
 * on a pasted link off; the deploy after turns them on.
 */
export const EMBEDS_IN_SLASH_MENU = true;

/** KB-6: buttons ship to both schemas first, with "Button" off; the deploy after turns it on. */
export const BUTTONS_IN_SLASH_MENU = true;

/**
 * KB-7: date mentions ship to both schemas first, with the @ menu's dates
 * ("today", "next friday", "2026-12-24") and "Date or reminder" off; the
 * deploy after turns them on.
 */
export const DATE_MENTIONS_IN_MENUS = true;

const HIDDEN_SLASH_ITEMS = new Set(["audio", "heading_4", "heading_5", "heading_6"]);

const schema = keeperAppSchema;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseEditor = BlockNoteEditor<any, any, any>;

/**
 * Puts a mermaid code block holding `text` at the caret: in place of an empty
 * paragraph (updateBlock keeps its id and children), otherwise after the
 * caret's block. Never inside a code block's text.
 */
function insertMermaidBlock(editor: LooseEditor, text: string, afterBlockId?: string): void {
  const block = { type: "codeBlock", props: { language: MERMAID_LANGUAGE }, content: text };
  const current = afterBlockId
    ? (editor.getBlock(afterBlockId) ?? editor.getTextCursorPosition().block)
    : editor.getTextCursorPosition().block;
  const target = isEmptyParagraphBlock(current)
    ? editor.updateBlock(current, block)
    : editor.insertBlocks([block], current, "after")[0];
  if (target) editor.setTextCursorPosition(target, "end");
}

type BuilderState =
  | { mode: "insert"; afterBlockId: string; model: FlowchartModel }
  | { mode: "save"; blockId: string; model: FlowchartModel; openedText: string };

/** A code block's text, or null for any other block. */
function codeBlockText(block: { type?: string; content?: unknown } | undefined): string | null {
  if (!block || block.type !== "codeBlock" || !Array.isArray(block.content)) return null;
  return block.content.map((c: { text?: string }) => c.text ?? "").join("");
}

interface FailedUpload {
  key: string;
  blockId?: string | undefined;
  file: File;
  retrying: boolean;
}

type Loaded =
  | { doc: Y.Doc; tooNew: boolean; local: LocalDoc | null; pending: Uint8Array | null }
  | { error: true }
  | { unavailable: true }
  | null;

/** With a copy on the device, how long the server may take before the copy opens alone. */
const SERVER_WAIT_MS = 4000;

export default function PageEditor(props: PageEditorProps) {
  const { client } = useSession();
  const { orgId, pageId } = props;
  const [loaded, setLoaded] = React.useState<Loaded>(null);
  const [attempt, setAttempt] = React.useState(0);
  // Whose device copy: read when the page opens. A profile that arrives later
  // does not reopen the page; the next visit keeps it.
  const userIdRef = React.useRef(props.userId);
  userIdRef.current = props.userId;

  React.useEffect(() => {
    let alive = true;
    setLoaded(null);
    const doc = new Y.Doc();
    const userId = userIdRef.current;
    const local =
      userId && typeof indexedDB !== "undefined" ? bindLocalDoc(localDocName(userId, orgId, pageId), doc) : null;
    // A page made on this device is loaded from the server once its create
    // has landed (KN-3); offline, at once from the device's seeded copy.
    const load = async () => {
      await awaitPageCreated(orgId, pageId, { failOffline: true });
      return loadSeededDoc(client.pages, orgId, pageId);
    };
    openPageDoc({ doc, local, load, serverWaitMs: SERVER_WAIT_MS })
      .then((opened) => {
        if (!alive) return;
        if (opened.kind === "unavailable") setLoaded({ unavailable: true });
        else {
          // Opened here: part of the offline set for 14 days (KN-4).
          if (local && userId) void noteOpened(userId, orgId, pageId);
          setLoaded({ doc, local, pending: opened.pending, tooNew: isDocTooNewForApp(opened.schemaVersion) });
        }
      })
      .catch(() => alive && setLoaded({ error: true }));
    return () => {
      alive = false;
      void local?.destroy();
    };
  }, [client, orgId, pageId, attempt]);

  // Not loaded for want of a network: try again once it is back.
  const failed = loaded !== null && ("error" in loaded || "unavailable" in loaded);
  React.useEffect(() => {
    if (!failed) return;
    const retry = () => setAttempt((n) => n + 1);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);

  // KB-1: a page written by a newer app opens read-only, before any save.
  const tooNew = loaded !== null && "doc" in loaded && loaded.tooNew;
  const { onReadOnly } = props;
  React.useEffect(() => {
    if (tooNew) onReadOnly("schema");
  }, [tooNew, onReadOnly]);

  if (loaded === null) return <EditorSkeleton />;
  if ("unavailable" in loaded) {
    return <p className="text-sm text-faint">Not available offline</p>;
  }
  if ("error" in loaded) {
    return (
      <div className="flex items-center gap-3 text-sm text-faint" role="alert">
        <span>Couldn&apos;t load this page.</span>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="h-7 rounded-[4px] border border-border px-2.5 text-xs font-medium text-foreground hover:bg-hover"
        >
          Retry
        </button>
      </div>
    );
  }
  return (
    <LoadedEditor
      key={pageId}
      doc={loaded.doc}
      local={loaded.local}
      pending={loaded.pending}
      {...props}
      editable={props.editable && !loaded.tooNew}
    />
  );
}

function EditorSkeleton() {
  return (
    <div aria-busy className="space-y-3 pt-1">
      <Skeleton className="h-4 w-[85%]" />
      <Skeleton className="h-4 w-[70%]" />
      <Skeleton className="h-4 w-[40%]" />
    </div>
  );
}

function LoadedEditor({
  doc,
  local,
  pending,
  userId,
  orgId,
  pageId,
  editable,
  userName,
  onStatus,
  onReadOnly,
  prepareUpload,
  onCreateSubpage,
  onSubpageLinked,
  onCreateDatabase,
  onCreateInlineDatabase,
  prompts,
  onPrompt,
  handleRef,
  onHasText,
  onPresence,
  canComment = false,
  pageKind = "",
  databaseId = null,
  slug,
  onOpenPage,
}: PageEditorProps & { doc: Y.Doc; local: LocalDoc | null; pending: Uint8Array | null }) {
  // KB-6: what blocks that act on the page (a button) need to know of it.
  const editorPage = React.useMemo(() => ({ pageId, kind: pageKind, databaseId, userId: userId ?? null }), [pageId, pageKind, databaseId, userId]);
  // KC-7: the page's threads, the counts in the margin, and the open popover.
  const comments = useComments(orgId, pageId, "all");
  const threads = React.useMemo(() => comments.data?.threads ?? [], [comments.data]);
  const commentCounts = React.useMemo(() => openCountsByBlock(threads), [threads]);
  const memberList = useMembers(orgId);
  const people = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const m of memberList.data ?? []) map.set(m.subjectId, m.displayName?.trim() || m.email || "Someone");
    return map;
  }, [memberList.data]);
  const [openThread, setOpenThread] = React.useState<{ blockId: string; startNew: boolean } | null>(null);
  const [changeVersion, setChangeVersion] = React.useState(0);
  const [rootEl, setRootEl] = React.useState<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const onOpen = (event: Event) => {
      const { blockId } = (event as CustomEvent<OpenThreadDetail>).detail;
      setOpenThread({ blockId, startNew: false });
      rootEl
        ?.querySelector(`[data-node-type="blockContainer"][data-id="${CSS.escape(blockId)}"]`)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    window.addEventListener(OPEN_THREAD_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_THREAD_EVENT, onOpen);
  }, [rootEl]);
  // KC-9: an inbox item opens the page at `#block-<id>` (or `#thread-<id>`):
  // scroll to the block, flash it, and open its thread for a comment.
  const arrival = React.useRef(0);
  usePlaceHash(rootEl !== null, (hash) => {
    const go = () => {
      const target = parseBlockHash(hash);
      if (!target || !rootEl) return;
      const el = rootEl.querySelector<HTMLElement>(`[data-node-type="blockContainer"][data-id="${CSS.escape(target.blockId)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.classList.add("keeper-flash");
      window.setTimeout(() => el.classList.remove("keeper-flash"), 1600);
      if (target.thread) setOpenThread({ blockId: target.blockId, startNew: false });
    };
    // After the document has drawn.
    window.clearTimeout(arrival.current);
    arrival.current = window.setTimeout(go, 150);
  });
  React.useEffect(() => () => window.clearTimeout(arrival.current), []);
  // KC-3: presence and cursors in the page's live room. One awareness per
  // document; BlockNote writes `user` (name, colour, cursor) into it, and
  // `keeper.userId` lets the presence bar show two tabs of one person once.
  const awareness = React.useMemo(() => new Awareness(doc), [doc]);
  React.useEffect(() => {
    if (userId) awareness.setLocalStateField("keeper", { userId });
  }, [awareness, userId]);
  React.useEffect(() => () => awareness.destroy(), [awareness]);
  const onPresenceRef = React.useRef(onPresence);
  onPresenceRef.current = onPresence;
  React.useEffect(() => {
    const report = () =>
      onPresenceRef.current?.(
        presentPeople(awareness.getStates() as Map<number, Record<string, unknown>>, doc.clientID, userId ?? null),
      );
    awareness.on("change", report);
    report();
    return () => {
      awareness.off("change", report);
      onPresenceRef.current?.([]);
    };
  }, [awareness, doc, userId]);
  const { resolvedTheme } = useTheme();
  const { client } = useSession();
  const { toast } = useToast();
  const [failedUploads, setFailedUploads] = React.useState<FailedUpload[]>([]);
  const [builder, setBuilder] = React.useState<BuilderState | null>(null);
  const [bookmarkPrompt, setBookmarkPrompt] = React.useState<{
    /** KB-5: a bookmark, or an embed of an allow-listed link. */
    kind?: "bookmark" | "embed";
    afterBlockId: string;
    url: string;
    submitting: boolean;
  } | null>(null);
  const [pastedLink, setPastedLink] = React.useState<{
    blockId: string;
    url: string;
    converting: boolean;
  } | null>(null);

  const fileUrlCache = React.useMemo(
    () =>
      createFileUrlCache(async (oId, fileId) => {
        const res = await client.pages.getFile(oId, fileId);
        return { downloadUrl: res.downloadUrl, expiresAt: res.expiresAt };
      }),
    [client],
  );

  const prepareUploadRef = React.useRef(prepareUpload);
  prepareUploadRef.current = prepareUpload;
  const uploadFile = React.useCallback(
    async (file: File, blockId?: string): Promise<string> => {
      const check = validateUploadSize(file);
      if (!check.ok) {
        toast(check.message);
        throw new Error(check.message);
      }
      try {
        const res = await client.pages.uploadFile(orgId, pageId, (await prepareUploadRef.current?.(file)) ?? file);
        if (blockId) {
          setFailedUploads((prev) => prev.filter((item) => item.blockId !== blockId));
        }
        return res.file.url;
      } catch (err) {
        const key = blockId ?? `${file.name}-${Date.now()}`;
        setFailedUploads((prev) => {
          const rest = prev.filter((item) => item.key !== key);
          return [...rest, { key, blockId, file, retrying: false }];
        });
        throw err;
      }
    },
    [client, orgId, pageId, toast],
  );

  const resolveFileUrl = React.useCallback(
    (url: string) => fileUrlCache.resolve(orgId, url),
    [fileUrlCache, orgId],
  );

  // KL-1: read when a link is clicked: the editor is made once for the page.
  const openPageRef = React.useRef({ slug, onOpenPage });
  openPageRef.current = { slug, onOpenPage };
  const created = useCreateBlockNote(
    withCollaboration({
      schema,
      links: {
        onClick: (event: MouseEvent) => {
          const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
          if (!link) return false;
          const { slug: here, onOpenPage: open } = openPageRef.current;
          const to = here && open ? pageTarget(link.href, window.location.origin, here) : null;
          if (to && !event.shiftKey && !event.altKey) open!(to, event);
          // What the editor does with a link by itself.
          else window.open(link.href, link.target);
          return true;
        },
      },
      extensions: EQUATIONS_IN_SLASH_MENU ? [syntaxHighlighter, equationInputRules] : [syntaxHighlighter],
      // KB-2: drop a block at another block's side to make columns.
      dropCursor: multiColumnDropCursor,
      uploadFile,
      resolveFileUrl,
      // Pasted Mermaid becomes a diagram block instead of paragraphs of code.
      pasteHandler: ({ event, editor: target, defaultPasteHandler }) => {
        const loose = target as unknown as LooseEditor;
        // KB-4: a synced block copied with "Copy and sync" pastes as that block.
        const syncedId = SYNCED_BLOCKS_IN_SLASH_MENU ? syncedIdFromPaste(event.clipboardData?.getData("text/plain")) : null;
        if (syncedId && loose.prosemirrorState.selection.empty) {
          insertOrUpdateBlockForSlashMenu(loose, { type: "syncedBlock", props: { syncedId } });
          return true;
        }
        const source = mermaidFromPaste(event.clipboardData?.getData("text/plain"));
        // Only at a plain caret outside code and tables: a paste over a
        // selection must replace it, and a table cell can't hold a diagram.
        const caretType = source ? loose.getTextCursorPosition().block.type : "";
        if (
          !source ||
          !loose.prosemirrorState.selection.empty ||
          caretType === "codeBlock" ||
          caretType === "table"
        ) {
          return defaultPasteHandler();
        }
        insertMermaidBlock(loose, source);
        return true;
      },
      collaboration: {
        fragment: doc.getXmlFragment(PAGE_DOC_FRAGMENT),
        user: { name: userName || "Someone", color: presenceColour(userId ?? userName ?? "") },
        provider: { awareness },
        showCursorLabels: "activity",
      },
    }),
    [doc, awareness, uploadFile, resolveFileUrl],
  );
  // BlockNote's generics do not survive this repo's exactOptionalPropertyTypes
  // (its PartialBlock unions); the editor is used through its untyped face.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const editor = created as unknown as BlockNoteEditor<any, any, any>;

  const retryFailedUpload = React.useCallback(
    async (item: FailedUpload) => {
      setFailedUploads((prev) =>
        prev.map((entry) => (entry.key === item.key ? { ...entry, retrying: true } : entry)),
      );
      try {
        const res = await client.pages.uploadFile(orgId, pageId, (await prepareUploadRef.current?.(item.file)) ?? item.file);
        if (item.blockId) {
          const existing = editor.getBlock(item.blockId);
          if (existing) {
            editor.updateBlock(existing, {
              props: { url: res.file.url, name: item.file.name },
            });
          }
        }
        setFailedUploads((prev) => prev.filter((entry) => entry.key !== item.key));
      } catch {
        setFailedUploads((prev) =>
          prev.map((entry) => (entry.key === item.key ? { ...entry, retrying: false } : entry)),
        );
      }
    },
    [client, editor, orgId, pageId],
  );

  const sync = useDocSync({ orgId, pageId, doc, enabled: editable, onStatus, onReadOnly, local, pending, userId, awareness });

  // KC-13: Cmd-S (Ctrl-S) keeps a checkpoint in the page's history now. The
  // whole document goes with it, so what was just typed is in the checkpoint
  // even if the room has not saved it yet.
  const saving = React.useRef(false);
  React.useEffect(() => {
    if (!editable) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      if (saving.current) return;
      saving.current = true;
      client.pages
        .saveDoc(orgId, pageId, {
          update: Y.encodeStateAsUpdate(doc),
          stateVector: Y.encodeStateVector(doc),
          schemaVersion: APP_SCHEMA_VERSION,
          checkpoint: true,
        })
        .then(() => toast("Saved to the page's history"))
        .catch(() => toast("Couldn't save a checkpoint; your edits keep saving"))
        .finally(() => {
          saving.current = false;
        });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, client, orgId, pageId, doc, toast]);

  React.useImperativeHandle(
    handleRef,
    () => ({
      focusStart: () => {
        const first = editor.document[0];
        editor.focus();
        if (first) editor.setTextCursorPosition(first, "start");
      },
      focusEnd: () => {
        const last = editor.document[editor.document.length - 1];
        editor.focus();
        if (last) editor.setTextCursorPosition(last, "end");
      },
      refresh: sync.refresh,
    }),
    [editor, sync],
  );

  // Whether the page has notes, for the meeting panel's Enhance.
  const onHasTextRef = React.useRef(onHasText);
  onHasTextRef.current = onHasText;
  React.useEffect(() => {
    if (!onHasTextRef.current) return;
    let last: boolean | null = null;
    const report = () => {
      const has = blocksHaveText(editor.document as Parameters<typeof blocksHaveText>[0]);
      if (has !== last) {
        last = has;
        onHasTextRef.current?.(has);
      }
    };
    report();
    const off = editor.onChange(report);
    return () => {
      if (typeof off === "function") off();
    };
  }, [editor]);

  // KC-8: `@` offers members, then pages by title; a person becomes a
  // `mention`, a page a `pageLink`.
  const getMentionItems = React.useCallback(
    async (query: string): Promise<DefaultReactSuggestionItem[]> => {
      const q = query.trim().toLowerCase();
      const peopleItems: DefaultReactSuggestionItem[] = (memberList.data ?? [])
        .filter((m) => m.subjectId.startsWith("usr_"))
        .map((m) => ({ id: m.subjectId, name: m.displayName?.trim() || m.email || "Someone", email: m.email ?? "" }))
        .filter((m) => !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
        .slice(0, 6)
        .map((m) => ({
          title: m.name,
          ...(m.email ? { subtext: m.email } : {}),
          group: "People",
          onItemClick: () => editor.insertInlineContent([{ type: "mention", props: { userId: m.id } }, " "]),
        }));
      let pageItems: DefaultReactSuggestionItem[] = [];
      if (q) {
        try {
          const found = await client.pages.searchTitles(orgId, q, 6);
          pageItems = found
            .filter((p) => p.id !== pageId)
            .map((p) => ({
              title: p.title || "Untitled",
              group: "Pages",
              icon: p.icon ? <span aria-hidden>{p.icon}</span> : <FileText size={18} />,
              onItemClick: () => editor.insertInlineContent([{ type: "pageLink", props: { pageId: p.id } }, " "]),
            }));
        } catch {
          pageItems = [];
        }
      }
      // KB-7: a date the query names ("today", "next friday", "2026-12-24").
      const day = DATE_MENTIONS_IN_MENUS ? dateFromQuery(q || "today") : null;
      const dateItems: DefaultReactSuggestionItem[] = day
        ? [
            {
              title: formatMentionDate(day, false),
              subtext: day,
              group: "Date",
              icon: <CalendarDays size={18} />,
              onItemClick: () => editor.insertInlineContent([{ type: "dateMention", props: { date: day, endDate: "", includeTime: false, reminder: "" } }, " "]),
            },
          ]
        : [];
      return [...dateItems, ...peopleItems, ...pageItems];
    },
    [memberList.data, client, orgId, pageId, editor],
  );

  const getItems = React.useCallback(
    async (query: string) => {
      const items: DefaultReactSuggestionItem[] = getDefaultReactSlashMenuItems(editor).filter(
        (item) => !HIDDEN_SLASH_ITEMS.has((item as { key?: string }).key ?? ""),
      );
      const page: DefaultReactSuggestionItem = {
        title: "Page",
        subtext: "Add a page inside this one",
        aliases: ["page", "subpage", "child"],
        group: "Basic blocks",
        icon: <FileText size={18} />,
        onItemClick: () => {
          void onCreateSubpage().then((created) => {
            if (!created) return;
            editor.insertInlineContent([{ type: "pageLink", props: { pageId: created.id } }, " "]);
            onSubpageLinked(created.href);
          });
        },
      };
      const callout: DefaultReactSuggestionItem = {
        title: "Callout",
        subtext: "Make writing stand out",
        aliases: ["callout", "note", "info", "tip"],
        group: "Basic blocks",
        icon: <MessageSquareQuote size={18} />,
        onItemClick: () => {
          const current = editor.getTextCursorPosition().block;
          editor.insertBlocks(
            [{ type: "callout", props: { emoji: "💡", backgroundColor: "gray" } }],
            current,
            "after",
          );
          const next = editor.getTextCursorPosition().nextBlock;
          if (next) editor.setTextCursorPosition(next, "start");
        },
      };
      const bookmark: DefaultReactSuggestionItem = {
        title: "Bookmark",
        subtext: "Save a link as a visual card",
        aliases: ["bookmark", "web", "link", "url"],
        group: "Basic blocks",
        icon: <Bookmark size={18} />,
        onItemClick: () => {
          const current = editor.getTextCursorPosition().block;
          setPastedLink(null);
          setBookmarkPrompt({ afterBlockId: current.id, url: "", submitting: false });
        },
      };
      const diagram: DefaultReactSuggestionItem = {
        title: "Diagram",
        subtext: "Draw a flowchart, sequence or other diagram with Mermaid",
        aliases: ["diagram", "mermaid", "chart", "graph", "sequence"],
        group: "Basic blocks",
        icon: <Workflow size={18} />,
        onItemClick: () => insertMermaidBlock(editor, MERMAID_STARTER),
      };
      const flowchart: DefaultReactSuggestionItem = {
        title: "Flowchart",
        subtext: "Build a flowchart step by step, no code needed",
        aliases: ["flowchart", "flow", "process", "chart", "diagram", "steps"],
        group: "Basic blocks",
        icon: <GitFork size={18} />,
        onItemClick: () => {
          const current = editor.getTextCursorPosition().block;
          setBuilder({ mode: "insert", afterBlockId: current.id, model: starterFlowchart() });
        },
      };
      // KD-5: "Database" makes a full-page database inside this page.
      const database: DefaultReactSuggestionItem | null = onCreateDatabase
        ? {
            title: "Database",
            subtext: "Add a table inside this page",
            aliases: ["database", "table", "db", "tasks", "tracker"],
            group: "Basic blocks",
            icon: <Table2 size={18} />,
            onItemClick: () => {
              void onCreateDatabase().then((created) => {
                if (!created) return;
                editor.insertInlineContent([{ type: "pageLink", props: { pageId: created.id } }, " "]);
                onSubpageLinked(created.href);
              });
            },
          }
        : null;
      // KD-10: "Database – inline" puts a database in the page as a block. It
      // appears one deploy after the block reached both schemas (INLINE_DATABASE_IN_SLASH_MENU).
      const inlineDatabase: DefaultReactSuggestionItem | null =
        INLINE_DATABASE_IN_SLASH_MENU && onCreateInlineDatabase
          ? {
              title: "Database – inline",
              subtext: "A table in this page",
              aliases: ["database", "inline", "table", "db"],
              group: "Basic blocks",
              icon: <Table2 size={18} />,
              onItemClick: () => {
                const current = editor.getTextCursorPosition().block;
                void onCreateInlineDatabase().then((made) => {
                  if (!made) return;
                  editor.insertBlocks([{ type: "database", props: made }], current, "after");
                });
              },
            }
          : null;
      // KB-2: columns and a live table of contents, one deploy after the
      // blocks reached both schemas (COLUMNS_AND_CONTENTS_IN_SLASH_MENU).
      const layout: DefaultReactSuggestionItem[] = COLUMNS_AND_CONTENTS_IN_SLASH_MENU
        ? [
            {
              title: "Two columns",
              subtext: "Lay blocks out side by side",
              aliases: ["columns", "column", "two", "side", "layout"],
              group: "Basic blocks",
              icon: <Columns2 size={18} />,
              onItemClick: () => insertColumnList(editor, 2),
            },
            {
              title: "Three columns",
              subtext: "Lay blocks out in three",
              aliases: ["columns", "column", "three", "layout"],
              group: "Basic blocks",
              icon: <Columns3 size={18} />,
              onItemClick: () => insertColumnList(editor, 3),
            },
            {
              title: "Table of contents",
              subtext: "Links to this page's headings",
              aliases: ["toc", "contents", "outline", "headings"],
              group: "Basic blocks",
              icon: <ListTree size={18} />,
              onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "tableOfContents" }),
            },
          ]
        : [];
      // KB-3: block and inline equations, one deploy after both schemas knew them.
      const equations: DefaultReactSuggestionItem[] = EQUATIONS_IN_SLASH_MENU
        ? [
            {
              title: "Equation",
              subtext: "A block of LaTeX math",
              aliases: ["equation", "math", "latex", "tex", "formula", "$$"],
              group: "Basic blocks",
              icon: <Sigma size={18} />,
              onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "equation", props: { latex: "" } }),
            },
            {
              title: "Inline equation",
              subtext: "Math inside a line of text",
              aliases: ["inline", "equation", "math", "latex", "$"],
              group: "Inline",
              icon: <Radical size={18} />,
              onItemClick: () => editor.insertInlineContent([{ type: "inlineEquation", props: { latex: "" } }]),
            },
          ]
        : [];
      // KB-4: a synced block, made on this page, one deploy after both schemas knew it.
      // KB-5: an embed of a link from an allow-listed provider.
      const embed: DefaultReactSuggestionItem[] = EMBEDS_IN_SLASH_MENU
        ? [
            {
              title: "Embed",
              subtext: "YouTube, Figma, Loom, Vimeo and more",
              aliases: ["embed", "video", "youtube", "figma", "loom", "vimeo", "iframe"],
              group: "Basic blocks",
              icon: <MonitorPlay size={18} />,
              onItemClick: () => {
                const current = editor.getTextCursorPosition().block;
                setPastedLink(null);
                setBookmarkPrompt({ kind: "embed", afterBlockId: current.id, url: "", submitting: false });
              },
            },
          ]
        : [];
      // KB-6: a button; "Edit button" opens to choose its actions.
      const button: DefaultReactSuggestionItem[] = BUTTONS_IN_SLASH_MENU
        ? [
            {
              title: "Button",
              subtext: "Run actions with one click",
              aliases: ["button", "action", "automation", "template"],
              group: "Basic blocks",
              icon: <MousePointerClick size={18} />,
              onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "button", props: { label: "Button", actions: "" } }),
            },
          ]
        : [];
      const synced: DefaultReactSuggestionItem[] = SYNCED_BLOCKS_IN_SLASH_MENU
        ? [
            {
              title: "Synced block",
              subtext: "Show the same content on several pages",
              aliases: ["synced", "sync", "shared", "mirror", "transclusion"],
              group: "Basic blocks",
              icon: <RefreshCcw size={18} />,
              onItemClick: () => {
                const current = editor.getTextCursorPosition().block;
                void client.pages
                  .createSyncedBlock(orgId, { originPageId: pageId })
                  .then((made) => {
                    editor.insertBlocks([{ type: "syncedBlock", props: { syncedId: made.syncedBlock.id } }], current, "after");
                  })
                  .catch(() => toast("Couldn't make a synced block"));
              },
            },
          ]
        : [];
      // KB-7: a date (click it to set a reminder).
      const dateItem: DefaultReactSuggestionItem[] = DATE_MENTIONS_IN_MENUS
        ? [
            {
              title: "Date or reminder",
              subtext: "Today's date; click it to change it or be reminded",
              aliases: ["date", "reminder", "remind", "today", "deadline"],
              group: "Inline",
              icon: <CalendarDays size={18} />,
              onItemClick: () =>
                editor.insertInlineContent([{ type: "dateMention", props: { date: isoDay(new Date()), endDate: "", includeTime: false, reminder: "" } }, " "]),
            },
          ]
        : [];
      // "Page", "Database", "Callout", "Bookmark", "Diagram" and "Flowchart" join Basic blocks.
      const ours = [page, ...(database ? [database] : []), ...(inlineDatabase ? [inlineDatabase] : []), callout, bookmark, diagram, flowchart, ...layout, ...synced, ...embed, ...button, ...equations.filter((i) => i.group !== "Inline")];
      const at = items.findIndex((i) => i.group !== items[0]?.group);
      const all = at < 0 ? [...items, ...ours] : [...items.slice(0, at), ...ours, ...items.slice(at)];
      // The "Inline" group goes last.
      all.push(...equations.filter((i) => i.group === "Inline"), ...dateItem);
      if (onPrompt) {
        all.push(
          ...promptGroups(prompts ?? []).flatMap((g) => g.prompts).map((p) => ({
            title: p.name,
            aliases: PROMPT_ALIASES,
            group: PROMPT_GROUP,
            icon: <MessageCircle size={18} />,
            onItemClick: () => onPrompt(p),
          })),
        );
      }
      return promptsFirst(filterSuggestionItems(all, query), query);
    },
    [prompts, onPrompt, editor, onCreateSubpage, onSubpageLinked, onCreateDatabase, onCreateInlineDatabase, client, orgId, pageId, toast],
  );

  const insertBookmarkBlock = React.useCallback(
    async (url: string, target: { mode: "after" | "replace"; blockId: string }) => {
      let title = "";
      let description = "";
      let siteName = "";
      try {
        const res = await client.pages.linkPreview(orgId, url);
        title = res.preview.title ?? "";
        description = res.preview.description ?? "";
        siteName = res.preview.siteName ?? "";
      } catch {
        // Fallback: bookmark block displays the hostname.
      }
      const existing = editor.getBlock(target.blockId);
      const newBlock = {
        type: "bookmark",
        props: { url, title, description, siteName },
      };
      if (existing && target.mode === "replace") {
        editor.replaceBlocks([existing], [newBlock]);
      } else if (existing) {
        editor.insertBlocks([newBlock], existing, "after");
      } else {
        const last = editor.document[editor.document.length - 1];
        if (last) editor.insertBlocks([newBlock], last, "after");
      }
    },
    [client, editor, orgId],
  );

  // KB-5: an embed, with the provider's title and height when it answers.
  const insertEmbedBlock = React.useCallback(
    async (url: string, target: { mode: "after" | "replace"; blockId: string }) => {
      const local = embedFor(url);
      if (!local) {
        await insertBookmarkBlock(url, target);
        toast("This link can't be embedded, so it was added as a bookmark");
        return;
      }
      let title = "";
      let height = 0;
      try {
        const res = await client.pages.resolveEmbed(orgId, url);
        title = res.title;
        height = res.height;
      } catch {
        // The table's own answer is enough to frame it.
      }
      const newBlock = { type: "embed", props: { url, provider: local.provider, embedUrl: local.embedUrl, height, title } };
      const existing = editor.getBlock(target.blockId);
      if (existing && target.mode === "replace") editor.replaceBlocks([existing], [newBlock]);
      else if (existing) editor.insertBlocks([newBlock], existing, "after");
    },
    [client, editor, insertBookmarkBlock, orgId, toast],
  );

  const handleBookmarkSubmit = React.useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!bookmarkPrompt) return;
      const valid = parseBareHttpUrl(bookmarkPrompt.url);
      if (!valid) {
        toast("Enter a valid http or https link");
        return;
      }
      setBookmarkPrompt((prev) => (prev ? { ...prev, submitting: true } : null));
      const target = { mode: "after" as const, blockId: bookmarkPrompt.afterBlockId };
      if (bookmarkPrompt.kind === "embed") await insertEmbedBlock(valid, target);
      else await insertBookmarkBlock(valid, target);
      setBookmarkPrompt(null);
    },
    [bookmarkPrompt, insertBookmarkBlock, insertEmbedBlock, toast],
  );

  // "Edit flowchart" under a builder-made diagram in this editor reopens it.
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onEdit = (event: Event) => {
      const { blockId } = (event as CustomEvent<EditFlowchartDetail>).detail ?? {};
      if (!editable || !blockId) return;
      const text = codeBlockText(editor.getBlock(blockId));
      const model = text === null ? null : flowchartFromBlockText(text);
      if (model && text !== null) setBuilder({ mode: "save", blockId, model, openedText: text });
    };
    root.addEventListener(EDIT_FLOWCHART_EVENT, onEdit);
    return () => root.removeEventListener(EDIT_FLOWCHART_EVENT, onEdit);
  }, [editable, editor]);

  const saveFlowchart = React.useCallback(
    (model: FlowchartModel) => {
      if (!builder) return;
      const text = flowchartBlockText(model);
      if (builder.mode === "save") {
        const block = editor.getBlock(builder.blockId);
        // Overwrite only what was opened: if someone changed or replaced the
        // block meanwhile, their work stays and the flowchart goes after it.
        if (block && codeBlockText(block) === builder.openedText) {
          editor.updateBlock(block, { content: text });
        } else {
          insertMermaidBlock(editor, text, block ? block.id : undefined);
          toast("The diagram changed while you edited it, so this was added as a new flowchart.");
        }
      } else {
        insertMermaidBlock(editor, text, builder.afterBlockId);
      }
      setBuilder(null);
    },
    [builder, editor, toast],
  );

  const handlePaste = React.useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (!editable) return;
      // Pastes into dialogs portalled from here (the flowchart builder)
      // bubble through React too; only the page itself makes bookmarks.
      if (!(e.target instanceof Node) || !editor.domElement?.contains(e.target)) return;
      const text = e.clipboardData.getData("text/plain");
      const url = parseBareHttpUrl(text);
      if (!url) return;
      try {
        const current = editor.getTextCursorPosition().block;
        if (isEmptyParagraphBlock(current)) {
          setBookmarkPrompt(null);
          setPastedLink({ blockId: current.id, url, converting: false });
        }
      } catch {
        // Ignore if cursor is not in a block.
      }
    },
    [editable, editor],
  );

  const handleEmbedPastedLink = React.useCallback(async () => {
    if (!pastedLink) return;
    setPastedLink((prev) => (prev ? { ...prev, converting: true } : null));
    await insertEmbedBlock(pastedLink.url, { mode: "replace", blockId: pastedLink.blockId });
    setPastedLink(null);
  }, [insertEmbedBlock, pastedLink]);

  const handleConvertPastedLink = React.useCallback(async () => {
    if (!pastedLink) return;
    setPastedLink((prev) => (prev ? { ...prev, converting: true } : null));
    await insertBookmarkBlock(pastedLink.url, { mode: "replace", blockId: pastedLink.blockId });
    setPastedLink(null);
  }, [insertBookmarkBlock, pastedLink]);

  return (
    <div
      ref={(el) => {
        rootRef.current = el;
        setRootEl(el);
      }}
      className="keeper-editor relative -mx-[2px]"
      onPaste={handlePaste}
    >
      {bookmarkPrompt ? (
        <form
          onSubmit={(e) => void handleBookmarkSubmit(e)}
          className="mb-3 flex flex-wrap items-center gap-2 rounded-[6px] border border-border bg-popover p-2 shadow-sm"
        >
          <input
            type="url"
            autoFocus
            value={bookmarkPrompt.url}
            onChange={(e) =>
              setBookmarkPrompt((prev) => (prev ? { ...prev, url: e.target.value } : null))
            }
            placeholder={bookmarkPrompt.kind === "embed" ? "https://www.youtube.com/watch?v=…" : "https://example.com"}
            aria-label={bookmarkPrompt.kind === "embed" ? "Link to embed" : "Bookmark URL"}
            className="h-8 min-w-[200px] flex-1 rounded-[4px] border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-faint focus:border-primary focus:outline-none"
          />
          <button
            type="submit"
            disabled={bookmarkPrompt.submitting}
            className="h-8 rounded-[6px] bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {bookmarkPrompt.submitting ? "Adding…" : bookmarkPrompt.kind === "embed" ? "Embed link" : "Create bookmark"}
          </button>
          <button
            type="button"
            onClick={() => setBookmarkPrompt(null)}
            className="h-8 rounded-[6px] px-2.5 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            Cancel
          </button>
        </form>
      ) : null}
      {pastedLink ? (
        <div
          role="dialog"
          aria-label="Paste options"
          className="mb-3 flex items-center justify-between gap-3 rounded-[6px] border border-border bg-popover px-3 py-2 text-sm shadow-sm"
        >
          <span className="truncate text-muted-foreground">
            Create bookmark for <span className="text-foreground">{pastedLink.url}</span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {EMBEDS_IN_SLASH_MENU && embedFor(pastedLink.url) ? (
              <button
                type="button"
                disabled={pastedLink.converting}
                onClick={() => void handleEmbedPastedLink()}
                className="h-7 rounded-[6px] border border-border px-2.5 text-xs font-medium text-foreground hover:bg-hover disabled:opacity-50"
              >
                Embed
              </button>
            ) : null}
            <button
              type="button"
              disabled={pastedLink.converting}
              onClick={() => void handleConvertPastedLink()}
              className="h-7 rounded-[6px] bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {pastedLink.converting ? "Creating…" : "Bookmark"}
            </button>
            <button
              type="button"
              onClick={() => setPastedLink(null)}
              className="h-7 rounded-[4px] px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}
      {failedUploads.length > 0 ? (
        <div className="mb-3 space-y-1.5" role="status" aria-live="polite">
          {failedUploads.map((item) => (
            <div
              key={item.key}
              className="flex items-center justify-between gap-3 rounded-[6px] border border-border bg-sidebar px-3 py-2 text-sm"
            >
              <span className="truncate text-muted-foreground">
                Upload failed: <span className="text-foreground">{item.file.name}</span>
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={item.retrying}
                  onClick={() => void retryFailedUpload(item)}
                  className="h-7 rounded-[4px] border border-border px-2.5 text-xs font-medium text-foreground hover:bg-hover disabled:opacity-50"
                >
                  {item.retrying ? "Retrying…" : "Retry"}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setFailedUploads((prev) => prev.filter((entry) => entry.key !== item.key))
                  }
                  className="h-7 rounded-[4px] px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {builder ? (
        <FlowchartBuilder
          open
          mode={builder.mode}
          initial={builder.model}
          onCancel={() => setBuilder(null)}
          onSave={saveFlowchart}
        />
      ) : null}
      <EditorPageContext.Provider value={editorPage}>
      <BlockNoteView
        editor={editor}
        editable={editable}
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        slashMenu={false}
        sideMenu={false}
        onChange={() => setChangeVersion((n) => n + 1)}
      >
        <SuggestionMenuController triggerCharacter="/" getItems={getItems} />
        <SuggestionMenuController triggerCharacter="@" getItems={getMentionItems} />
        <SideMenuController
          sideMenu={(props) => (
            <SideMenu
              {...props}
              dragHandleMenu={() => (
                <DragHandleMenu>
                  <RemoveBlockItem>Delete</RemoveBlockItem>
                  <BlockColorsItem>Colors</BlockColorsItem>
                  <TableRowHeaderItem>Header row</TableRowHeaderItem>
                  <TableColumnHeaderItem>Header column</TableColumnHeaderItem>
                  {canComment ? <CommentMenuItem onComment={(blockId) => setOpenThread({ blockId, startNew: true })} /> : null}
                </DragHandleMenu>
              )}
            />
          )}
        />
      </BlockNoteView>
      </EditorPageContext.Provider>
      {editable ? <DictationControl editor={editor} root={rootEl} orgId={orgId} /> : null}
      <CommentMargin
        root={rootEl}
        counts={commentCounts}
        version={changeVersion + threads.length}
        openBlockId={openThread?.blockId ?? null}
        onOpen={(blockId) => setOpenThread((cur) => (cur?.blockId === blockId ? null : { blockId, startNew: false }))}
      />
      {openThread ? (
        <ThreadPopover
          root={rootEl}
          orgId={orgId}
          pageId={pageId}
          blockId={openThread.blockId}
          threads={threads.filter((t) => t.blockId === openThread.blockId)}
          startNew={openThread.startNew}
          people={people}
          me={userId ?? null}
          canComment={canComment}
          onClose={() => setOpenThread(null)}
        />
      ) : null}
    </div>
  );
}
