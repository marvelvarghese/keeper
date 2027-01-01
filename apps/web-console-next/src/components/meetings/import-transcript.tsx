"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { MEETING_TITLE_MAX_LENGTH } from "@saas/contracts/meetings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { decodeTranscript, titleFromFile, tooLargeToImport, TRANSCRIPT_FILES } from "@/lib/meetings/import-transcript";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/** A transcript from elsewhere becomes a meeting page (KV-7): paste it, or choose its file. */
export function ImportTranscript({ orgId, slug, className }: { orgId: string; slug: string; className?: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant="secondary" className={className} onClick={() => setOpen(true)}>
        Import transcript
      </Button>
      <ImportTranscriptDialog orgId={orgId} slug={slug} open={open} onOpenChange={setOpen} />
    </>
  );
}

export function ImportTranscriptDialog({ orgId, slug, open, onOpenChange }: { orgId: string; slug: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <ImportForm orgId={orgId} slug={slug} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const TOO_LARGE = "It is larger than 2 MB";

function ImportForm({ orgId, slug, onClose }: { orgId: string; slug: string; onClose: () => void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const picker = React.useRef<HTMLInputElement>(null);
  const [title, setTitle] = React.useState("");
  const [pasted, setPasted] = React.useState("");
  const [file, setFile] = React.useState<{ name: string; text: string } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const text = file?.text ?? pasted;

  const choose = async (chosen: File | undefined) => {
    if (!chosen) return;
    setError(null);
    if (tooLargeToImport(chosen.size)) return setError(TOO_LARGE);
    try {
      setFile({ name: chosen.name, text: decodeTranscript(new Uint8Array(await chosen.arrayBuffer())) });
      setTitle((now) => now || titleFromFile(chosen.name));
    } catch {
      setError("The file could not be opened");
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (tooLargeToImport(new Blob([text]).size)) return setError(TOO_LARGE);
    setBusy(true);
    setError(null);
    try {
      const { meeting } = await client.meetings.importTranscript(orgId, { text, ...(title.trim() ? { title: title.trim() } : {}) });
      qc.setQueryData(qk.meetingByPage(orgId, meeting.pageId), meeting);
      void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
      void qc.invalidateQueries({ queryKey: qk.meetings(orgId), refetchType: "none" });
      onClose();
      router.push(pagePath(slug, meeting.pageId));
    } catch (err) {
      const { code, message } = err as { code?: string; message?: string };
      setError(code === "validation_failed" && message ? message : "The transcript could not be imported. Try again.");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4">
      <div className="grid gap-1 pr-8">
        <DialogTitle>Import a transcript</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          It becomes a meeting page you can write notes from, search and ask about.
        </DialogDescription>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="import-title" className="text-xs font-medium text-muted-foreground">
          Title
        </label>
        <Input id="import-title" value={title} maxLength={MEETING_TITLE_MAX_LENGTH} placeholder="Imported transcript" onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="import-text" className="text-xs font-medium text-muted-foreground">
          Transcript
        </label>
        {file ? (
          <div className="flex items-center gap-2 rounded-sm border border-input px-2.5 py-2 text-sm">
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{file.name}</span>
            <Button
              size="icon"
              variant="quiet"
              aria-label={`Remove ${file.name}`}
              onClick={() => {
                setFile(null);
                setError(null);
              }}
            >
              <X aria-hidden />
            </Button>
          </div>
        ) : (
          <textarea
            id="import-text"
            value={pasted}
            rows={8}
            placeholder={"Priya: Shall we start?\nTom: Yes, let's."}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "import-error" : undefined}
            onChange={(e) => {
              setPasted(e.target.value);
              setError(null);
            }}
            className="block w-full resize-y rounded-sm border border-input bg-transparent px-2.5 py-2 text-base text-foreground placeholder:text-faint md:text-sm"
          />
        )}
        <p className="text-xs text-muted-foreground">Paste it, or choose a .vtt, .srt or .txt file of up to 2 MB.</p>
      </div>
      {error ? (
        <p id="import-error" role="alert" className="text-sm text-destructive-strong">
          {error}
        </p>
      ) : null}
      <DialogFooter className="items-center">
        <input
          ref={picker}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          accept={TRANSCRIPT_FILES}
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button variant="secondary" className="mr-auto" onClick={() => picker.current?.click()}>
          Choose a file
        </Button>
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={busy} disabled={text.trim() === ""}>
          Import
        </Button>
      </DialogFooter>
    </form>
  );
}
