"use client";

import "@blocknote/mantine/style.css";
import "./editor.css";

import * as React from "react";
import * as Y from "yjs";
import { useTheme } from "next-themes";
import { FileText, MessageSquareQuote } from "lucide-react";
import { filterSuggestionItems, type BlockNoteEditor } from "@blocknote/core";
import { withCollaboration } from "@blocknote/core/yjs";
import { syntaxHighlighter } from "@blocknote/code-block";
import { BlockNoteView } from "@blocknote/mantine";
import {
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from "@blocknote/react";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { REMOTE_ORIGIN, type DocSyncStatus } from "@/lib/doc-sync";
import { createFileUrlCache, validateUploadSize } from "@/lib/files";
import { useSession } from "@/lib/session";
import { keeperAppSchema } from "./schema";
import { useDocSync } from "./use-doc-sync";

/**
 * The page's block editor: BlockNote bound to the page's Yjs document.
 *
 * The document is loaded from the server first and the editor is created on
 * it; nothing is ever created locally (every page is seeded server-side with
 * its one root, and two writers each creating a root would leave two). The
 * schema is BlockNote's default, the same one pages-worker reads with:
 * a block type the browser knows and the server does not would vanish from
 * the projection, and one the server knows and the browser does not would be
 * deleted by y-prosemirror on load. So file blocks (image, video, audio, file)
 * stay in the schema and are only hidden from the slash menu until uploads
 * exist (the next task).
 *
 * Loaded with next/dynamic from the page screen only, so sign-in and Home do
 * not download it.
 */

export interface PageEditorHandle {
  /** Put the caret at the start of the first block. */
  focusStart: () => void;
}

export interface PageEditorProps {
  orgId: string;
  pageId: string;
  editable: boolean;
  /** Shown to collaborators (KP3); required by BlockNote's collaboration. */
  userName: string;
  onStatus: (status: DocSyncStatus) => void;
  onReadOnly: (reason: "trashed" | "forbidden") => void;
  /** The slash menu's "Page": make a child page; the editor links to it. */
  onCreateSubpage: () => Promise<{ id: string; href: string } | null>;
  /** Called after the link to a new child page is in the document. */
  onSubpageLinked: (href: string) => void;
  handleRef?: React.Ref<PageEditorHandle>;
}

/** Slash menu entries this release does not offer. */
const HIDDEN_SLASH_ITEMS = new Set(["audio", "heading_4", "heading_5", "heading_6"]);

const schema = keeperAppSchema;

interface FailedUpload {
  key: string;
  blockId?: string | undefined;
  file: File;
  retrying: boolean;
}

export default function PageEditor(props: PageEditorProps) {
  const { client } = useSession();
  const { orgId, pageId } = props;
  const [loaded, setLoaded] = React.useState<{ doc: Y.Doc } | { error: true } | null>(null);

  React.useEffect(() => {
    let alive = true;
    setLoaded(null);
    client.pages
      .getDoc(orgId, pageId)
      .then(({ state }) => {
        if (!alive) return;
        const doc = new Y.Doc();
        Y.applyUpdate(doc, state, REMOTE_ORIGIN);
        setLoaded({ doc });
      })
      .catch(() => alive && setLoaded({ error: true }));
    return () => {
      alive = false;
    };
  }, [client, orgId, pageId]);

  if (loaded === null) return <EditorSkeleton />;
  if ("error" in loaded) return <p className="text-faint">Couldn&apos;t load this page.</p>;
  return <LoadedEditor key={pageId} doc={loaded.doc} {...props} />;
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
  orgId,
  pageId,
  editable,
  userName,
  onStatus,
  onReadOnly,
  onCreateSubpage,
  onSubpageLinked,
  handleRef,
}: PageEditorProps & { doc: Y.Doc }) {
  const { resolvedTheme } = useTheme();
  const { client } = useSession();
  const { toast } = useToast();
  const [failedUploads, setFailedUploads] = React.useState<FailedUpload[]>([]);

  const fileUrlCache = React.useMemo(
    () =>
      createFileUrlCache(async (oId, fileId) => {
        const res = await client.pages.getFile(oId, fileId);
        return { downloadUrl: res.downloadUrl, expiresAt: res.expiresAt };
      }),
    [client],
  );

  const uploadFile = React.useCallback(
    async (file: File, blockId?: string): Promise<string> => {
      const check = validateUploadSize(file);
      if (!check.ok) {
        toast(check.message);
        throw new Error(check.message);
      }
      try {
        const res = await client.pages.uploadFile(orgId, pageId, file);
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

  const created = useCreateBlockNote(
    withCollaboration({
      schema,
      extensions: [syntaxHighlighter],
      uploadFile,
      resolveFileUrl,
      collaboration: {
        fragment: doc.getXmlFragment(PAGE_DOC_FRAGMENT),
        user: { name: userName || "Someone", color: "#2F6FEB" },
      },
    }),
    [doc, uploadFile, resolveFileUrl],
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
        const res = await client.pages.uploadFile(orgId, pageId, item.file);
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

  useDocSync({ orgId, pageId, doc, enabled: editable, onStatus, onReadOnly });

  React.useImperativeHandle(
    handleRef,
    () => ({
      focusStart: () => {
        const first = editor.document[0];
        editor.focus();
        if (first) editor.setTextCursorPosition(first, "start");
      },
    }),
    [editor],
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
            editor.insertInlineContent([{ type: "link", href: created.href, content: "Untitled" }, " "]);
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
      // "Page" and "Callout" join Basic blocks.
      const at = items.findIndex((i) => i.group !== items[0]?.group);
      const all =
        at < 0 ? [...items, page, callout] : [...items.slice(0, at), page, callout, ...items.slice(at)];
      return filterSuggestionItems(all, query);
    },
    [editor, onCreateSubpage, onSubpageLinked],
  );

  return (
    <div className="keeper-editor -mx-[2px]">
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
      <BlockNoteView
        editor={editor}
        editable={editable}
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        slashMenu={false}
      >
        <SuggestionMenuController triggerCharacter="/" getItems={getItems} />
      </BlockNoteView>
    </div>
  );
}
