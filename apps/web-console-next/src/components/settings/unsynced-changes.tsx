"use client";

import * as React from "react";
import * as Y from "yjs";
import { useFrame } from "@/components/app/frame-context";
import { markUnsent, unsentRegistry } from "@/components/app/use-device-sync";
import { useUnsynced } from "@/components/app/use-unsynced";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { bindLocalDoc, localDocName } from "@/lib/local-doc";
import type { UnsyncedEntry } from "@/lib/offline-store";
import { exportUnsynced, reasonLabel } from "@/lib/unsynced";
import { Field } from "./field";

/** Hand a text file to the person: a download. */
function downloadText(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Settings → My account → Unsynced changes (keeper-offline KN-4, design §5):
 * the pages whose edits the server refused, kept on this device. Each can be
 * exported as Markdown (converted here, in the browser) or discarded (its
 * device copy deleted, after a confirm). Nothing shows when there are none.
 */
export function UnsyncedChanges() {
  const { workspace, user } = useFrame();
  const { toast } = useToast();
  const { entries, list } = useUnsynced(workspace.id, user?.id);
  const [exporting, setExporting] = React.useState<string | null>(null);
  const [discarding, setDiscarding] = React.useState<UnsyncedEntry | null>(null);

  if (!list || !user || entries.length === 0) return null;
  const userId = user.id;

  const onExport = async (entry: UnsyncedEntry) => {
    setExporting(entry.pageId);
    try {
      const { docToMarkdown } = await import("@/components/editor/markdown-export");
      await exportUnsynced(entry, {
        openDoc: async (pageId) => {
          const doc = new Y.Doc();
          const local = bindLocalDoc(localDocName(userId, workspace.id, pageId), doc);
          await local.whenSynced;
          return {
            doc,
            close: async () => {
              await local.destroy();
              doc.destroy();
            },
          };
        },
        toMarkdown: docToMarkdown,
        save: downloadText,
      });
    } catch {
      toast("Couldn't export this page");
    } finally {
      setExporting(null);
    }
  };

  return (
    <Field label="Unsynced changes">
      <p className="mb-2 text-sm text-muted-foreground">
        These changes couldn&apos;t be saved to Keeper. They&apos;re kept on this device until you export or discard them.
      </p>
      <ul className="divide-y rounded-md border">
        {entries.map((entry) => (
          <li key={entry.pageId} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">{entry.title.trim() || "Untitled"}</div>
              <div className="truncate text-xs text-faint">{reasonLabel(entry.reason)}</div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="text-xs"
              loading={exporting === entry.pageId}
              onClick={() => void onExport(entry)}
            >
              Export as Markdown
            </Button>
            <Button variant="quiet" size="sm" className="text-xs" onClick={() => setDiscarding(entry)}>
              Discard
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={discarding !== null}
        onOpenChange={(open) => (open ? undefined : setDiscarding(null))}
        title={`Discard changes to '${discarding?.title.trim() || "Untitled"}'?`}
        description="The copy on this device is deleted. This can't be undone."
        confirmLabel="Discard"
        onConfirm={async () => {
          if (!discarding) return;
          markUnsent(unsentRegistry(userId, workspace.id), discarding.pageId, false);
          await list.discard(discarding.pageId);
          setDiscarding(null);
        }}
      />
    </Field>
  );
}
