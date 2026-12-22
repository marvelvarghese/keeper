"use client";

import * as React from "react";
import * as Y from "yjs";
import Link from "next/link";
import { Awareness } from "y-protocols/awareness";
import { useQuery } from "@tanstack/react-query";
import type { BlockNoteEditor } from "@blocknote/core";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import { useTheme } from "next-themes";
import { PAGE_DOC_FRAGMENT, type GetSyncedBlockResponse } from "@saas/contracts/pages";
import { Copy, ExternalLink, MoreHorizontal, Unlink } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { DocSync, REMOTE_ORIGIN } from "@/lib/doc-sync";
import { pagePath } from "@/lib/routes";
import { APP_SCHEMA_VERSION, isDocTooNewForApp } from "@/lib/schema-version";
import { useSession } from "@/lib/session";
import { createSyncedDocSyncClient, syncedClipboardText, syncedLabel, unsyncedBlocks } from "@/lib/synced";
import { keeperAppSchema } from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseEditor = BlockNoteEditor<any, any, any>;

/** Events the nested editor handles itself: the page's editor around it must not see them too. */
const OWN_EVENTS = ["keydown", "keypress", "keyup", "beforeinput", "input", "paste", "cut", "copy", "drop", "dragover", "compositionstart", "compositionend"];

export default function SyncedEditor({ syncedId, blockId, outer }: { syncedId: string; blockId: string; outer: LooseEditor }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const meta = useQuery<GetSyncedBlockResponse>({
    queryKey: ["synced-block", workspace.id, syncedId],
    queryFn: () => client.pages.getSyncedBlock(workspace.id, syncedId),
    retry: false,
    staleTime: 30_000,
  });
  const doc = useQuery({
    queryKey: ["synced-doc", workspace.id, syncedId],
    queryFn: () => client.pages.getSyncedDoc(workspace.id, syncedId),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  if (meta.isError || doc.isError) {
    return (
      <p contentEditable={false} className="w-full rounded-[4px] border border-dashed border-border px-3 py-2 text-sm text-faint">
        No access to this synced block
      </p>
    );
  }
  if (!meta.data || !doc.data) return <p className="w-full text-sm text-faint">Loading the synced block…</p>;
  return (
    <SyncedDocEditor
      orgId={workspace.id}
      workspaceSlug={workspace.slug}
      syncedId={syncedId}
      blockId={blockId}
      outer={outer}
      meta={meta.data}
      initial={doc.data.state}
      tooNew={isDocTooNewForApp(doc.data.schemaVersion)}
    />
  );
}

function SyncedDocEditor(props: {
  orgId: string;
  workspaceSlug: string;
  syncedId: string;
  blockId: string;
  outer: LooseEditor;
  meta: GetSyncedBlockResponse;
  initial: Uint8Array;
  tooNew: boolean;
}) {
  const { orgId, syncedId, blockId, outer, meta, initial, tooNew } = props;
  const { client } = useSession();
  const { resolvedTheme } = useTheme();
  const { toast } = useToast();
  const [readOnly, setReadOnly] = React.useState(false);
  const shell = React.useRef<HTMLDivElement | null>(null);

  // The synced document, filled from the server before the editor binds to it.
  const ydoc = React.useMemo(() => {
    const d = new Y.Doc();
    Y.applyUpdate(d, initial, REMOTE_ORIGIN);
    return d;
  }, [initial]);
  const awareness = React.useMemo(() => new Awareness(ydoc), [ydoc]);
  const editable = outer.isEditable && meta.canEdit && !tooNew && !readOnly;

  const editor = useCreateBlockNote(
    withCollaboration({
      schema: keeperAppSchema,
      collaboration: {
        fragment: ydoc.getXmlFragment(PAGE_DOC_FRAGMENT),
        // No live room for a synced document yet: no one else's cursor is drawn.
        user: { name: "Someone", color: "#8a8a8a" },
        provider: { awareness },
        showCursorLabels: "activity",
      },
    }),
    [ydoc, awareness],
  ) as unknown as LooseEditor;

  // The autosave loop, as a page's (lib/doc-sync.ts), on the synced routes.
  React.useEffect(() => {
    if (!meta.canEdit || tooNew) return;
    const sync = new DocSync(ydoc, createSyncedDocSyncClient(client.pages, orgId, syncedId, APP_SCHEMA_VERSION), {
      onReadOnly: () => setReadOnly(true),
    });
    const onHide = () => void sync.flush({ keepalive: true });
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      void sync.flush({ keepalive: true });
      sync.dispose();
    };
  }, [client.pages, orgId, syncedId, ydoc, meta.canEdit, tooNew]);

  // Keep the page's editor out of the nested one's typing, pasting and dropping.
  React.useEffect(() => {
    const el = shell.current;
    if (!el) return;
    const stop = (e: Event) => e.stopPropagation();
    for (const type of OWN_EVENTS) el.addEventListener(type, stop);
    return () => {
      for (const type of OWN_EVENTS) el.removeEventListener(type, stop);
    };
  }, []);

  const copyAndSync = async () => {
    try {
      await navigator.clipboard.writeText(syncedClipboardText(syncedId));
      toast("Copied. Paste it into a page to show this block there too.");
    } catch {
      toast("Could not copy to the clipboard");
    }
  };

  const unsync = () => {
    const current = outer.getBlock(blockId);
    if (!current) return;
    outer.replaceBlocks([current], unsyncedBlocks(editor.document) as never);
  };

  const origin = meta.pages.find((p) => p.id === meta.syncedBlock.originPageId);

  return (
    <div
      ref={shell}
      contentEditable={false}
      data-synced-id={syncedId}
      className="keeper-synced group/synced relative w-full rounded-[4px] outline outline-1 outline-transparent transition-[outline-color] focus-within:outline-border hover:outline-border"
    >
      <div className="pointer-events-none absolute -top-2.5 right-1 z-10 flex items-center gap-1 opacity-0 transition-opacity group-focus-within/synced:pointer-events-auto group-focus-within/synced:opacity-100 group-hover/synced:pointer-events-auto group-hover/synced:opacity-100">
        <span className="rounded-[3px] bg-background px-1.5 text-[11px] text-muted-foreground">{syncedLabel(meta.pages.length)}</span>
        {outer.isEditable ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Synced block menu" className="flex h-5 w-5 items-center justify-center rounded-[3px] bg-background text-muted-foreground hover:bg-hover hover:text-foreground">
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void copyAndSync()}>
                <Copy className="mr-2 h-4 w-4" /> Copy and sync
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={unsync}>
                <Unlink className="mr-2 h-4 w-4" /> Unsync
              </DropdownMenuItem>
              {origin ? (
                <DropdownMenuItem asChild>
                  <Link href={pagePath(props.workspaceSlug, origin.id)}>
                    <ExternalLink className="mr-2 h-4 w-4" /> Go to original
                  </Link>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className={cn("py-1", !editable && "opacity-95")}>
        <BlockNoteView editor={editor as never} editable={editable} theme={resolvedTheme === "dark" ? "dark" : "light"} />
      </div>
    </div>
  );
}
