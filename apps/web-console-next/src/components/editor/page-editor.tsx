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
import { REMOTE_ORIGIN, type DocSyncStatus } from "@/lib/doc-sync";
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
const HIDDEN_SLASH_ITEMS = new Set(["image", "video", "audio", "file", "heading_4", "heading_5", "heading_6"]);

const schema = keeperAppSchema;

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

  const created = useCreateBlockNote(
    withCollaboration({
      schema,
      extensions: [syntaxHighlighter],
      collaboration: {
        fragment: doc.getXmlFragment(PAGE_DOC_FRAGMENT),
        user: { name: userName || "Someone", color: "#2F6FEB" },
      },
    }),
    [doc],
  );
  // BlockNote's generics do not survive this repo's exactOptionalPropertyTypes
  // (its PartialBlock unions); the editor is used through its untyped face.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const editor = created as unknown as BlockNoteEditor<any, any, any>;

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
