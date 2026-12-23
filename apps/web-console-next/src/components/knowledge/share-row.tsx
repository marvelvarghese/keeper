"use client";

// KE-7: copies chosen values of a person or company to a teamspace. What will
// be seen there is on the screen before it is sent; the notes never are.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SharePreviewResponse, ValueChoice as Choice } from "@saas/contracts/knowledge";
import { useTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { startingFields, unchosen } from "@/lib/knowledge";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { ValueChoice } from "./value-choice";

export function ShareRowDialog({ orgId, rowId, title, open, onOpenChange }: { orgId: string; rowId: string; title: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[460px]">
        <DialogTitle>Share {title || "Untitled"} with a teamspace</DialogTitle>
        <DialogDescription>Its people see only what is ticked. Your notes, meetings and tasks stay yours.</DialogDescription>
        {open ? <Body orgId={orgId} rowId={rowId} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Body({ orgId, rowId, onDone }: { orgId: string; rowId: string; onDone: () => void }) {
  const teamspaces = useTeamspaces(orgId);
  const places = (teamspaces.data ?? []).filter((t) => !t.archivedAt && (t.level === "edit" || t.level === "full"));
  const [picked, setPicked] = React.useState<string | null>(null);
  const teamspaceId = picked ?? (places.length === 1 ? places[0]!.id : null);
  const place = places.find((t) => t.id === teamspaceId);
  if (teamspaces.data && places.length === 0) return <p className="text-sm text-muted-foreground">There is no teamspace you can edit in.</p>;
  return (
    <>
      <Select value={teamspaceId ?? ""} onValueChange={setPicked}>
        <SelectTrigger aria-label="Teamspace">
          <SelectValue placeholder="Choose a teamspace" />
        </SelectTrigger>
        <SelectContent>
          {places.map((t) => (
            <SelectItem key={t.id} value={t.id}>
              {t.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {place ? <Fields key={place.id} orgId={orgId} rowId={rowId} teamspaceId={place.id} name={place.name} onDone={onDone} /> : null}
    </>
  );
}

function Fields({ orgId, rowId, teamspaceId, name, onDone }: { orgId: string; rowId: string; teamspaceId: string; name: string; onDone: () => void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const preview = useQuery<SharePreviewResponse>({
    queryKey: [...qk.pages(orgId), "share", rowId, teamspaceId],
    queryFn: () => client.knowledge.sharePreview(orgId, rowId, teamspaceId),
    staleTime: 0,
    gcTime: 0,
    retry: 1,
    refetchOnWindowFocus: false,
  });
  const [ticked, setTicked] = React.useState<ReadonlySet<string> | null>(null);
  const [choices, setChoices] = React.useState<Record<string, Choice>>({});
  const [busy, setBusy] = React.useState(false);
  if (preview.isError) return <p className="text-sm text-muted-foreground">You can&apos;t share it with {name}.</p>;
  if (!preview.data) return <Skeleton className="h-32 w-full" />;
  const { fields, match } = preview.data;
  const on = ticked ?? new Set(startingFields(fields));
  const open = unchosen(fields, on, choices);
  const toggle = (key: string) => {
    const next = new Set(on);
    if (!next.delete(key)) next.add(key);
    setTicked(next);
  };
  const share = async () => {
    setBusy(true);
    try {
      await client.knowledge.share(orgId, rowId, { teamspaceId, fields: [...on], choices });
      void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
      void qc.invalidateQueries({ queryKey: ["databases", orgId] });
      toast(`Shared with ${name}`);
      onDone();
    } catch {
      toast("Couldn't share it. Try again.");
      void preview.refetch();
      setBusy(false);
    }
  };
  return (
    <>
      {match ? <p className="text-sm text-muted-foreground">{name} has this one already. What you share is added to it.</p> : null}
      <ul className="-mx-1 space-y-1 text-[15px]">
        {fields.map((f) => (
          <li key={f.key}>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-sm px-1 py-1 hover:bg-hover touch:min-h-11 touch:py-2.5">
              <input type="checkbox" checked={f.fixed === true || on.has(f.key)} disabled={busy || f.fixed} onChange={() => toggle(f.key)} className="mt-[3px] h-4 w-4 shrink-0 accent-foreground" />
              <span className="w-20 shrink-0 text-muted-foreground">{f.name}</span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{f.mine}</span>
            </label>
            {f.differs && on.has(f.key) ? (
              <div className="pl-[118px] max-sm:pl-7">
                <ValueChoice
                  name={f.name}
                  value={choices[f.key]}
                  disabled={busy}
                  onChange={(c) => setChoices((was) => ({ ...was, [f.key]: c }))}
                  options={[
                    { choice: "theirs", text: f.theirs!, from: `as ${name} has it` },
                    { choice: "mine", text: f.mine!, from: "as you have it" },
                  ]}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button loading={busy} disabled={open.length > 0} onClick={() => void share()}>
          Share with {name}
        </Button>
      </DialogFooter>
    </>
  );
}
