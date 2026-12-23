"use client";

// KE-7: makes two rows for one person or company one. The page that is open
// stays; the other's values, notes and links come to it.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MergePreviewResponse, ValueChoice as Choice } from "@saas/contracts/knowledge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { mergeProblem } from "@/lib/knowledge";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { ValueChoice } from "./value-choice";

/** `other`: the one to merge, when it is known; else the member finds it. */
export function MergeRowsDialog({ orgId, rowId, databaseId, title, other, open, onOpenChange }: { orgId: string; rowId: string; databaseId: string; title: string; other: string | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [found, setFound] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open) setFound(null);
  }, [open]);
  const otherId = found ?? other;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[460px]">
        <DialogTitle>Merge into {title || "Untitled"}</DialogTitle>
        <DialogDescription>The other&apos;s notes, comments, meetings and tasks come here, and it goes to the trash. Restoring it later does not bring them back to it.</DialogDescription>
        {!open ? null : otherId ? (
          <Choose key={otherId} orgId={orgId} rowId={rowId} otherId={otherId} onDone={() => onOpenChange(false)} />
        ) : (
          <Find orgId={orgId} rowId={rowId} databaseId={databaseId} onFound={setFound} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Find({ orgId, rowId, databaseId, onFound }: { orgId: string; rowId: string; databaseId: string; onFound: (id: string) => void }) {
  const { client } = useSession();
  const [query, setQuery] = React.useState("");
  const q = query.trim();
  const rows = useQuery({
    queryKey: ["databases", orgId, databaseId, "merge", q],
    queryFn: () => client.databases.query(orgId, databaseId, { ...(q ? { filter: { and: [{ property: "title", op: "contains" as const, value: q }] } } : { sorts: [{ property: "title", direction: "asc" as const }] }), limit: 20 }),
    staleTime: 5_000,
    placeholderData: (previous) => previous,
  });
  const list = (rows.data?.rows ?? []).filter((r) => r.id !== rowId);
  return (
    <div>
      <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find the other one by name" aria-label="Find the other one by name" />
      <ul className="-mx-2 mt-2 max-h-64 overflow-y-auto">
        {list.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onFound(r.id)} className="flex min-h-9 w-full items-center rounded-sm px-2 text-left text-[15px] hover:bg-hover touch:min-h-11">
              <span className="truncate">{r.title || "Untitled"}</span>
            </button>
          </li>
        ))}
        {rows.data && list.length === 0 ? <li className="px-2 py-1.5 text-sm text-muted-foreground">No one by that name</li> : null}
      </ul>
    </div>
  );
}

function Choose({ orgId, rowId, otherId, onDone }: { orgId: string; rowId: string; otherId: string; onDone: () => void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const preview = useQuery<MergePreviewResponse>({
    queryKey: [...qk.pages(orgId), "merge", rowId, otherId],
    queryFn: () => client.knowledge.mergePreview(orgId, rowId, otherId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [choices, setChoices] = React.useState<Record<string, Choice>>({});
  const [busy, setBusy] = React.useState(false);
  if (preview.isError)
    return (
      <>
        <p className="text-sm text-muted-foreground">{mergeProblem(preview.error)}</p>
        <DialogFooter>
          <Button variant="secondary" loading={preview.isFetching} onClick={() => void preview.refetch()}>
            Try again
          </Button>
        </DialogFooter>
      </>
    );
  if (!preview.data) return <Skeleton className="h-32 w-full" />;
  const { keep, other, fields } = preview.data;
  const merge = async () => {
    setBusy(true);
    try {
      await client.knowledge.merge(orgId, rowId, otherId, { choices, seen: Object.fromEntries(fields.map((f) => [f.key, f.seen])) });
      void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
      void qc.invalidateQueries({ queryKey: ["databases", orgId] });
      toast(`Merged ${other.title || "Untitled"} into ${keep.title || "Untitled"}`);
      onDone();
    } catch (error) {
      toast(mergeProblem(error));
      // What was chosen may not be what is there now.
      setChoices({});
      void preview.refetch();
      setBusy(false);
    }
  };
  return (
    <>
      {fields.length === 0 ? (
        <p className="text-[15px]">
          {other.title || "Untitled"} has nothing that differs.
        </p>
      ) : (
        <dl className="space-y-3 text-[15px]">
          {fields.map((f) => (
            <div key={f.key}>
              <dt className="text-xs font-medium text-muted-foreground">{f.name}</dt>
              <dd className="-mx-1 mt-1">
                <ValueChoice
                  name={f.name}
                  value={choices[f.key]}
                  disabled={busy}
                  onChange={(c) => setChoices((was) => ({ ...was, [f.key]: c }))}
                  options={[
                    { choice: "mine", text: f.mine, from: "on this page" },
                    { choice: "theirs", text: f.theirs, from: "on the other" },
                  ]}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button loading={busy} disabled={fields.some((f) => !choices[f.key])} onClick={() => void merge()}>
          Merge
        </Button>
      </DialogFooter>
    </>
  );
}
