"use client";

import * as React from "react";
import { UsersRound, X } from "lucide-react";
import { GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, type PublicGroup } from "@saas/contracts/membership";
import { useFrame } from "@/components/app/frame-context";
import { useGroup, useGroupActions, useGroups } from "@/components/groups/use-groups";
import { AddPeople } from "@/components/teamspaces/add-people";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { peopleCount } from "@/lib/sharing";
import { useMembers } from "@/lib/use-members";
import { Field } from "./field";

/**
 * KT-4: the workspace's groups, for its owners and admins. A page or a
 * teamspace shared with a group is its people's while they are in it.
 */
export function GroupsSection() {
  const { workspace } = useFrame();
  const groups = useGroups(workspace.id);
  const [making, setMaking] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);

  return (
    <div>
      <p className="text-sm text-muted-foreground">
        Share a page or a teamspace with a group, and everyone in it has access while they are in it.
      </p>
      <div className="mt-4">
        {making ? (
          <NewGroupForm
            onDone={(made) => {
              setMaking(false);
              // A new group is empty: go straight to adding people.
              if (made) setOpenId(made.id);
            }}
          />
        ) : (
          <Button variant="secondary" onClick={() => setMaking(true)}>
            New group
          </Button>
        )}
      </div>
      {groups.isLoading ? (
        <div aria-busy className="mt-5 space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : groups.data === undefined ? (
        <div className="mt-5">
          <p className="text-muted-foreground">Couldn&apos;t load groups.</p>
          <Button variant="secondary" className="mt-3" onClick={() => void groups.refetch()}>
            Try again
          </Button>
        </div>
      ) : groups.data.length === 0 ? (
        <p className="mt-5 text-faint">No groups yet.</p>
      ) : (
        <ul className="mt-5">
          {groups.data.map((g) => (
            <li key={g.id} className="flex min-h-11 items-center gap-3">
              <UsersRound className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={g.name}>
                {g.name}
              </span>
              <span className="shrink-0 text-muted-foreground">{peopleCount(g.memberCount)}</span>
              <Button variant="quiet" size="sm" aria-label={`Manage ${g.name}`} onClick={() => setOpenId(g.id)}>
                Manage
              </Button>
            </li>
          ))}
        </ul>
      )}
      <GroupDialog group={groups.data?.find((g) => g.id === openId) ?? null} onClose={() => setOpenId(null)} />
    </div>
  );
}

function NewGroupForm({ onDone }: { onDone: (made: PublicGroup | null) => void }) {
  const { workspace } = useFrame();
  const actions = useGroupActions(workspace.id);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || name.trim() === "") return;
    setBusy(true);
    const made = await actions.create({ name: name.trim() });
    setBusy(false);
    if (made) onDone(made);
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-wrap gap-2">
      <Input
        autoFocus
        aria-label="Name of the new group"
        placeholder="Name"
        value={name}
        maxLength={GROUP_NAME_MAX}
        onChange={(e) => setName(e.target.value)}
        className="min-w-[160px] flex-1"
      />
      <Button variant="quiet" disabled={busy} onClick={() => onDone(null)}>
        Cancel
      </Button>
      <Button type="submit" loading={busy} disabled={name.trim() === ""}>
        Create
      </Button>
    </form>
  );
}

function GroupDialog({ group, onClose }: { group: PublicGroup | null; onClose: () => void }) {
  // Keep showing it while the dialog animates shut.
  const last = React.useRef<PublicGroup | null>(null);
  if (group) last.current = group;
  const shown = group ?? last.current;
  return (
    <Dialog open={group !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent aria-describedby={undefined} className="max-w-[520px] grid-cols-[minmax(0,1fr)]">
        <DialogTitle className="truncate pr-8">{shown?.name}</DialogTitle>
        {shown ? <GroupSettings key={shown.id} group={shown} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function GroupSettings({ group: g, onClose }: { group: PublicGroup; onClose: () => void }) {
  const { workspace } = useFrame();
  const actions = useGroupActions(workspace.id);
  const managed = g.managedBy === "scim";
  const [name, setName] = React.useState(g.name);
  const [description, setDescription] = React.useState(g.description ?? "");
  const [deleting, setDeleting] = React.useState(false);
  const ids = { name: React.useId(), description: React.useId() };
  React.useEffect(() => setName(g.name), [g.name]);
  React.useEffect(() => setDescription(g.description ?? ""), [g.description]);

  const saveName = async () => {
    const next = name.trim();
    if (next === "" || next === g.name) setName(g.name);
    else if (!(await actions.update(g.id, { name: next }))) setName(g.name);
  };
  const saveDescription = async () => {
    const next = description.trim();
    if (next !== (g.description ?? "") && !(await actions.update(g.id, { description: next || null }))) setDescription(g.description ?? "");
  };
  const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") e.currentTarget.blur();
  };

  return (
    <div className="space-y-5">
      {managed ? <p className="text-sm text-muted-foreground">Your identity provider manages this group. Change its name and people there.</p> : null}
      {managed ? null : (
        <>
          <Field label="Name" htmlFor={ids.name}>
            <Input id={ids.name} value={name} maxLength={GROUP_NAME_MAX} onChange={(e) => setName(e.target.value)} onBlur={() => void saveName()} onKeyDown={blurOnEnter} />
          </Field>
          <Field label="Description" htmlFor={ids.description}>
            <Input
              id={ids.description}
              value={description}
              placeholder="What it is for"
              maxLength={GROUP_DESCRIPTION_MAX}
              onChange={(e) => setDescription(e.target.value)}
              onBlur={() => void saveDescription()}
              onKeyDown={blurOnEnter}
            />
          </Field>
        </>
      )}
      <GroupPeople group={g} managed={managed} />
      {managed ? null : (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <p className="min-w-0 flex-1 basis-[200px] text-xs text-muted-foreground">Its people lose what only the group gave them.</p>
          <Button variant="secondary" onClick={() => setDeleting(true)}>
            Delete group
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${g.name}?`}
        description="Its people lose access to the pages and teamspaces shared with it, unless they have it another way. This can't be undone."
        confirmLabel="Delete"
        onConfirm={async () => {
          if (await actions.remove(g.id)) onClose();
        }}
      />
    </div>
  );
}

function GroupPeople({ group: g, managed }: { group: PublicGroup; managed: boolean }) {
  const { workspace } = useFrame();
  const actions = useGroupActions(workspace.id);
  const detail = useGroup(workspace.id, g.id);
  const members = useMembers(workspace.id);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<{ id: string; name: string } | null>(null);
  const byId = React.useMemo(() => new Map((members.data ?? []).map((m) => [m.subjectId, m])), [members.data]);
  const inside = React.useMemo(() => new Set((detail.data?.members ?? []).map((m) => m.userId)), [detail.data]);
  const people = (detail.data?.members ?? []).map((m) => {
    const who = byId.get(m.userId);
    return { id: m.userId, name: who?.displayName?.trim() || who?.email?.trim() || "A member", email: who?.displayName?.trim() ? (who.email ?? null) : null };
  });
  const change = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    await run();
    setBusy(null);
  };
  return (
    <Field label="People">
      {managed ? null : <AddPeople inside={inside} busy={busy !== null} onAdd={(id) => change(id, () => actions.addMember(g.id, id))} />}
      {detail.isLoading ? (
        <div aria-busy className="space-y-2 pt-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : detail.data === undefined ? (
        <p className="py-2 text-sm text-muted-foreground">Couldn&apos;t load its people.</p>
      ) : people.length === 0 ? (
        <p className="py-2 text-sm text-faint">Nobody yet.</p>
      ) : (
        <ul className="pt-1">
          {people.map((p) => (
            <li key={p.id} className="flex min-h-11 items-center gap-2">
              <span className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className="truncate text-sm">{p.name}</span>
                {p.email ? <span className="hidden truncate text-xs text-muted-foreground sm:inline">{p.email}</span> : null}
              </span>
              {managed ? null : (
                <Button variant="quiet" size="icon" disabled={busy === p.id} aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}>
                  <X aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={`Remove ${removing?.name ?? "this person"}?`}
        description="They lose access to what is shared with the group, unless they have it another way."
        confirmLabel="Remove"
        onConfirm={async () => {
          if (removing) await change(removing.id, () => actions.removeMember(g.id, removing.id));
        }}
      />
    </Field>
  );
}
