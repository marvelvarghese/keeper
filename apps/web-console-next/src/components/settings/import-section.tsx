"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ImportSource, PublicImportJob } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { formatLastUsed } from "@/lib/agents";
import {
  FolderTooLargeError,
  importProgress,
  importSourceLabel,
  importStatusLabel,
  isActiveImport,
  problemCount,
  zipFolder,
  type PickedFile,
} from "@/lib/imports";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/**
 * Settings → Import (KR-5, design §6): two rows — a Notion export, a folder
 * of Markdown — and below them the member's imports, one line each, with
 * progress while they run, then Open, or their problems.
 */
export function ImportSection() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const [uploading, setUploading] = React.useState<ImportSource | null>(null);

  const jobsQuery = useQuery<PublicImportJob[]>({
    queryKey: qk.imports(orgId),
    queryFn: async () => (await client.imports.list(orgId)).importJobs,
    // Follow running imports; stop asking once none is.
    refetchInterval: (query) => ((query.state.data ?? []).some(isActiveImport) ? 2000 : false),
  });

  // When an import finishes, the tree has new pages.
  const finished = (jobsQuery.data ?? []).filter((j) => j.state === "done").map((j) => j.id).join(",");
  React.useEffect(() => {
    if (finished) void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
  }, [finished, orgId, qc]);

  const start = async (source: ImportSource, file: Blob, name: string) => {
    setUploading(source);
    try {
      await client.imports.create(orgId, file, { source, name });
      await qc.invalidateQueries({ queryKey: qk.imports(orgId) });
    } catch (err) {
      const status = (err as { status?: number }).status;
      toast(
        status === 429
          ? "Wait for an import to finish before starting another"
          : status === 413
            ? "That file is larger than 100 MB"
            : "Couldn't start the import",
      );
    } finally {
      setUploading(null);
    }
  };

  const onZip = (source: ImportSource) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void start(source, file, file.name);
  };

  const onFolder = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const list = [...(event.target.files ?? [])];
    event.target.value = "";
    if (list.length === 0) return;
    setUploading("markdown");
    try {
      const picked: PickedFile[] = await Promise.all(
        list.map(async (f) => ({
          path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
          bytes: new Uint8Array(await f.arrayBuffer()),
        })),
      );
      const folder = picked[0]!.path.split("/")[0] || "Markdown";
      const zip = zipFolder(picked);
      await start("markdown", new Blob([new Uint8Array(zip)], { type: "application/zip" }), `${folder}.zip`);
    } catch (err) {
      toast(err instanceof FolderTooLargeError ? err.message : "Couldn't read that folder");
      setUploading(null);
    }
  };

  const cancel = async (job: PublicImportJob) => {
    try {
      await client.imports.cancel(orgId, job.id);
    } catch {
      toast("Couldn't cancel that import");
    }
    await qc.invalidateQueries({ queryKey: qk.imports(orgId) });
  };

  const jobs = jobsQuery.data ?? [];

  return (
    <div className="space-y-6">
      <ul className="divide-y divide-border/70 border-y border-border/70" aria-label="Import from">
        <SourceRow
          title="Notion"
          hint="In Notion, export as Markdown & CSV with subpages, then choose the zip."
          busy={uploading === "notion"}
          disabled={uploading !== null}
        >
          <FilePicker label="Choose zip" accept=".zip,application/zip" onChange={onZip("notion")} disabled={uploading !== null} />
        </SourceRow>
        <SourceRow
          title="Markdown"
          hint="A folder of .md files and their images, or a zip of one."
          busy={uploading === "markdown"}
          disabled={uploading !== null}
        >
          <FilePicker label="Choose folder" directory onChange={(e) => void onFolder(e)} disabled={uploading !== null} />
          <FilePicker label="Choose zip" accept=".zip,application/zip" onChange={onZip("markdown")} disabled={uploading !== null} />
        </SourceRow>
      </ul>

      <div className="space-y-2">
        <h3 className="text-sm font-medium">Your imports</h3>
        {jobsQuery.isLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : jobsQuery.error ? (
          <p className="text-sm text-faint">Couldn&apos;t load your imports.</p>
        ) : jobs.length === 0 ? (
          <p className="text-sm text-faint">Nothing imported yet</p>
        ) : (
          <ul className="divide-y divide-border/70 border-y border-border/70" aria-label="Your imports">
            {jobs.map((job) => (
              <JobRow key={job.id} job={job} slug={workspace.slug} onCancel={() => void cancel(job)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SourceRow({
  title,
  hint,
  busy,
  children,
}: {
  title: string;
  hint: string;
  busy: boolean;
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="font-medium text-foreground">{title}</div>
        <div className="text-xs text-faint">{busy ? "Uploading…" : hint}</div>
      </div>
      <div className="flex shrink-0 gap-2">{children}</div>
    </li>
  );
}

function FilePicker({
  label,
  accept,
  directory,
  disabled,
  onChange,
}: {
  label: string;
  accept?: string;
  directory?: boolean;
  disabled: boolean;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  const input = React.useRef<HTMLInputElement>(null);
  // `webkitdirectory` is not in React's attribute types; every current browser reads it.
  const folderProps = directory ? ({ webkitdirectory: "", directory: "", multiple: true } as Record<string, unknown>) : {};
  return (
    <>
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </Button>
      <input ref={input} type="file" className="sr-only" tabIndex={-1} accept={accept} onChange={onChange} {...folderProps} />
    </>
  );
}

function JobRow({ job, slug, onCancel }: { job: PublicImportJob; slug: string; onCancel: () => void }) {
  const active = job.state === "queued" || job.state === "running";
  const progress = importProgress(job);
  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-foreground">{job.fileName}</div>
          <div className="text-xs text-muted-foreground">
            {importSourceLabel(job.source)} <span aria-hidden>·</span>{" "}
            <span className="text-faint">{formatLastUsed(job.createdAt)}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">
            {importStatusLabel(job)}
          </span>
          {active ? (
            <Button size="sm" variant="quiet" className="text-muted-foreground" onClick={onCancel}>
              Cancel
            </Button>
          ) : job.rootPageId && job.state === "done" ? (
            <Button size="sm" variant="secondary" asChild>
              <Link href={pagePath(slug, job.rootPageId)}>Open</Link>
            </Button>
          ) : null}
        </div>
      </div>
      {active ? (
        <div
          className="h-1 w-full overflow-hidden rounded-full bg-hover"
          role="progressbar"
          aria-label={`Importing ${job.fileName}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div className="h-full rounded-full bg-foreground/60 transition-[width]" style={{ width: `${progress * 100}%` }} />
        </div>
      ) : null}
      {job.errorCount > 0 ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none">{problemCount(job.errorCount)}</summary>
          <ul className="mt-1.5 space-y-1 pl-4">
            {job.errors.map((e, i) => (
              <li key={i} className="break-words">
                {e.path ? <span className="font-mono text-faint">{e.path}</span> : null}
                {e.path ? " — " : null}
                {e.reason}
              </li>
            ))}
            {job.errorCount > job.errors.length ? <li className="text-faint">and {job.errorCount - job.errors.length} more</li> : null}
          </ul>
        </details>
      ) : null}
    </li>
  );
}
