"use client";

import * as React from "react";
import type { PublicPage } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { downloadBlob, exportFormatLabel, type ExportFormat } from "@/lib/export";
import { useSession } from "@/lib/session";
import { EXPORT_OFF, isTurnedOff } from "@/lib/workspace-settings";
import { usePageAccess } from "./use-sharing";

/**
 * KR-6: the page menu's Export — Markdown or HTML, with or without the pages
 * under it (a zip, then). Downloads the file the server names.
 */
export function ExportDialog({ page, open, onOpenChange }: { page: PublicPage; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const [format, setFormat] = React.useState<ExportFormat>("markdown");
  const [subtree, setSubtree] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  // KT-5: the workspace may have turned exporting off.
  const turnedOff = usePageAccess(workspace.id, page.id, open).data?.allowed?.export === false;

  const run = async () => {
    setBusy(true);
    try {
      const { blob, fileName } = await client.pages.exportPage(workspace.id, page.id, { format, subtree });
      downloadBlob(blob, fileName);
      onOpenChange(false);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (isTurnedOff(err)) toast(EXPORT_OFF);
      else toast(status === 413 ? "That's too much to export at once (500 pages, 200 MB of files)" : "Couldn't export the page");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" aria-describedby={undefined}>
        <DialogTitle>Export</DialogTitle>
        {turnedOff ? (
          <p className="text-sm text-muted-foreground">{EXPORT_OFF}</p>
        ) : (
        <div className="space-y-4 pt-1">
          <div role="radiogroup" aria-label="Format" className="grid grid-cols-2 gap-2">
            {(["markdown", "html"] as const).map((f) => (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={format === f}
                onClick={() => setFormat(f)}
                className={cn(
                  "h-9 rounded-md border border-input text-sm text-muted-foreground transition-colors hover:bg-hover",
                  format === f && "border-foreground/40 bg-selected text-foreground",
                )}
              >
                {exportFormatLabel(f)}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={subtree} onChange={(e) => setSubtree(e.target.checked)} className="h-4 w-4" />
            Include sub-pages
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="quiet" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void run()} loading={busy}>
              Export
            </Button>
          </div>
        </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
