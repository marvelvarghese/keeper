"use client";

import * as React from "react";
import { X } from "lucide-react";
import { TEAMSPACE_NAME_MAX, type PublicTeamspace, type TeamspaceAccessMode, type TeamspaceJoinRole } from "@saas/contracts/pages";
import type { PublicTeamspaceMember, TeamspaceRole } from "@saas/contracts/membership";
import { useFrame } from "@/components/app/frame-context";
import { IconPicker } from "@/components/pages/icon-picker";
import { Field } from "@/components/settings/field";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { JOIN_ROLE_OPTIONS, TEAMSPACE_ROLE_OPTIONS, accessHint, accessLabel, addablePeople, teamspaceRoleLabel } from "@/lib/teamspaces";
import { useMembers } from "@/lib/use-members";
import { AccessSelect } from "./access-select";
import { TeamspaceIcon } from "./teamspace-icon";
import { useTeamspaceActions, useTeamspaceMembers } from "./use-teamspaces";

/**
 * KT-3: one teamspace's settings: name, icon, who can read it, what joining
 * gives, its people, and Archive. Its owners change them, and so do workspace
 * owners and admins; its other people read them.
 */
export function TeamspaceSettingsDialog({
  teamspace,
  focusMembers = false,
  onClose,
}: {
  /** Null: closed. */
  teamspace: PublicTeamspace | null;
  /** Start in "Add people" ("Members" in the teamspace's menu). */
  focusMembers?: boolean;
  onClose: () => void;
}) {
  // Keep showing it while the dialog animates shut.
  const last = React.useRef<PublicTeamspace | null>(null);
  if (teamspace) last.current = teamspace;
  const shown = teamspace ?? last.current;
  const people = React.useRef<HTMLDivElement>(null);
  return (
    <Dialog open={teamspace !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-[520px] grid-cols-[minmax(0,1fr)]"
        onOpenAutoFocus={(e) => {
          if (!focusMembers) return;
          e.preventDefault();
          (people.current?.querySelector<HTMLElement>("input") ?? people.current)?.focus();
        }}
      >
        <DialogTitle className="truncate pr-8">{shown?.name}</DialogTitle>
        {shown ? <Settings key={shown.id} teamspace={shown} peopleRef={people} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Settings({ teamspace: t, peopleRef, onClose }: { teamspace: PublicTeamspace; peopleRef: React.RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const { workspace } = useFrame();
  const actions = useTeamspaceActions(workspace.id);
  const [name, setName] = React.useState(t.name);
  const [iconOpen, setIconOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [confirm, setConfirm] = React.useState<"open" | "archive" | null>(null);
  const nameId = React.useId();
  const hintId = React.useId();
  React.useEffect(() => setName(t.name), [t.name]);

  const save = async (body: Parameters<typeof actions.update>[1]) => {
    setSaving(true);
    const saved = await actions.update(t.id, body);
    setSaving(false);
    return saved;
  };
  const saveName = async () => {
    const next = name.trim();
    if (next === "" || next === t.name) {
      setName(t.name);
      return;
    }
    if (!(await save({ name: next }))) setName(t.name);
  };
  const setAccess = (access: TeamspaceAccessMode) => {
    if (access === t.access) return;
    // Everyone in the workspace reads its pages from then on: asked first.
    if (access === "open") setConfirm("open");
    else void save({ access });
  };

  if (!t.canManage) {
    return (
      <div className="space-y-5">
        <Field label="Access">
          <p className="text-sm">
            {accessLabel(t.access)}. <span className="text-muted-foreground">{accessHint(t.access)}</span>
          </p>
        </Field>
        <People teamspace={t} peopleRef={peopleRef} />
      </div>
    );
  }

  const archived = t.archivedAt !== null;
  return (
    <div className="space-y-5">
      <Field label="Name" htmlFor={nameId}>
        <div className="flex gap-2">
          <IconPicker icon={t.icon} open={iconOpen} onOpenChange={setIconOpen} onPick={(icon) => void save({ icon })}>
            <button
              type="button"
              aria-label="Teamspace icon"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-sm border border-input hover:bg-hover touch:h-11 touch:w-11"
            >
              <TeamspaceIcon icon={t.icon} />
            </button>
          </IconPicker>
          <Input
            id={nameId}
            value={name}
            maxLength={TEAMSPACE_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void saveName()}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        </div>
      </Field>
      <Field label="Access">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <AccessSelect value={t.access} onChange={setAccess} disabled={saving} describedBy={hintId} />
          <span id={hintId} className="min-w-0 flex-1 basis-[200px] text-xs text-muted-foreground">
            {accessHint(t.access)}
          </span>
        </div>
      </Field>
      {t.access === "open" ? (
        <Field label="People who join">
          <Select value={t.defaultRole} disabled={saving} onValueChange={(v) => void save({ defaultRole: v as TeamspaceJoinRole })}>
            <SelectTrigger aria-label="What joining gives">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {JOIN_ROLE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      <People teamspace={t} peopleRef={peopleRef} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="min-w-0 flex-1 basis-[200px] text-xs text-muted-foreground">
          {archived ? "Archived: out of the sidebar, and its pages stay readable." : "Archiving takes it out of the sidebar. Its pages stay readable."}
        </p>
        {archived ? (
          <Button variant="secondary" loading={saving} onClick={() => void actions.unarchive(t.id)}>
            Bring back
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => setConfirm("archive")}>
            Archive
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirm === "open"}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        title={`Open ${t.name} to everyone?`}
        description="Everyone in the workspace can then read its pages and join."
        confirmLabel="Open it"
        onConfirm={async () => {
          await save({ access: "open" });
        }}
      />
      <ConfirmDialog
        open={confirm === "archive"}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        title={`Archive ${t.name}?`}
        description="It leaves everyone's sidebar. An owner can bring it back from Settings."
        confirmLabel="Archive"
        onConfirm={async () => {
          if (await actions.archive(t.id)) onClose();
        }}
      />
    </div>
  );
}

/** Its people with their access, and, for who manages it, adding and removing. */
function People({ teamspace: t, peopleRef }: { teamspace: PublicTeamspace; peopleRef: React.RefObject<HTMLDivElement | null> }) {
  const { workspace, user } = useFrame();
  const actions = useTeamspaceActions(workspace.id);
  const members = useTeamspaceMembers(workspace.id, t.id);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<PublicTeamspaceMember | null>(null);
  const leaving = removing?.subjectId === user?.id;
  const inside = React.useMemo(() => new Set((members.data ?? []).map((m) => m.subjectId)), [members.data]);

  const change = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    await run();
    setBusy(null);
  };

  return (
    <div ref={peopleRef} tabIndex={-1} className="focus:outline-none">
      <Field label="Members">
        {t.canManage ? <AddPeople inside={inside} busy={busy !== null} onAdd={(id) => change(id, () => actions.setMember(t.id, id, t.defaultRole))} /> : null}
        {members.isLoading ? (
          <div aria-busy className="space-y-2 pt-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : members.data === undefined ? (
          <p className="py-2 text-sm text-muted-foreground">Couldn&apos;t load its members.</p>
        ) : members.data.length === 0 ? (
          <p className="py-2 text-sm text-faint">Nobody yet.</p>
        ) : (
          <ul className="pt-1">
            {members.data.map((m) => (
              <PersonRow
                key={`${m.subjectId}:${m.via}`}
                member={m}
                self={m.subjectId === user?.id}
                canManage={t.canManage}
                busy={busy === m.subjectId}
                onRole={(role) => change(m.subjectId, () => actions.setMember(t.id, m.subjectId, role))}
                onRemove={() => setRemoving(m)}
              />
            ))}
          </ul>
        )}
      </Field>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={leaving ? `Leave ${t.name}?` : `Remove ${removing ? personName(removing) : "this person"}?`}
        description={
          t.access === "open"
            ? `${leaving ? "You" : "They"} can still read its pages, as everyone in the workspace can.`
            : `${leaving ? "You" : "They"} lose access to its pages.`
        }
        confirmLabel={leaving ? "Leave" : "Remove"}
        onConfirm={async () => {
          if (removing) await change(removing.subjectId, () => actions.removeMember(t.id, removing.subjectId, leaving));
        }}
      />
    </div>
  );
}

function personName(m: PublicTeamspaceMember): string {
  return m.displayName?.trim() || m.email?.trim() || "A member";
}

function PersonRow({
  member: m,
  self,
  canManage,
  busy,
  onRole,
  onRemove,
}: {
  member: PublicTeamspaceMember;
  self: boolean;
  canManage: boolean;
  busy: boolean;
  onRole: (role: TeamspaceRole) => Promise<void>;
  onRemove: () => void;
}) {
  const name = personName(m);
  // A role that comes from somewhere else than this list is changed there.
  const direct = m.via === "direct";
  return (
    <li className="flex min-h-11 items-center gap-2">
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="truncate text-sm" title={m.email ?? name}>
          {name}
          {self ? <span className="text-muted-foreground"> (you)</span> : null}
        </span>
      </span>
      {canManage && direct ? (
        <>
          <Select value={m.role} disabled={busy} onValueChange={(role) => void onRole(role as TeamspaceRole)}>
            <SelectTrigger quiet aria-label={`Access of ${name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {TEAMSPACE_ROLE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="quiet" size="icon" disabled={busy} aria-label={self ? "Leave the teamspace" : `Remove ${name}`} onClick={onRemove}>
            <X aria-hidden />
          </Button>
        </>
      ) : (
        <span className="shrink-0 px-2 text-sm text-muted-foreground">{teamspaceRoleLabel(m.role)}</span>
      )}
    </li>
  );
}

/** Type part of a name or email; pick a member. They get what joining gives, and the list changes it. */
function AddPeople({ inside, busy, onAdd }: { inside: ReadonlySet<string>; busy: boolean; onAdd: (userId: string) => Promise<void> }) {
  const { workspace } = useFrame();
  const members = useMembers(workspace.id);
  const [typed, setTyped] = React.useState("");
  const input = React.useRef<HTMLInputElement>(null);
  const found = addablePeople(typed, members.data ?? [], inside);
  const add = async (id: string) => {
    if (busy) return;
    setTyped("");
    input.current?.focus();
    await onAdd(id);
  };
  return (
    <div>
      <Input
        ref={input}
        value={typed}
        placeholder="Add people by name or email"
        aria-label="Add people by name or email"
        autoComplete="off"
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && found[0]) {
            e.preventDefault();
            void add(found[0].subjectId);
          } else if (e.key === "Escape" && typed !== "") {
            // The first Escape clears the field; the next closes the dialog.
            e.stopPropagation();
            setTyped("");
          }
        }}
      />
      <div aria-live="polite">
        {found.length > 0 ? (
          <ul aria-label="People to add" className="mt-1 rounded-md border p-1">
            {found.map((p) => (
              <li key={p.subjectId}>
                <button
                  type="button"
                  onClick={() => void add(p.subjectId)}
                  className="flex h-8 w-full items-baseline gap-2 rounded-sm px-2 text-left text-sm leading-8 hover:bg-hover touch:h-11 touch:leading-[44px]"
                >
                  <span className="truncate">{p.name}</span>
                  {p.detail ? <span className="truncate text-xs text-muted-foreground">{p.detail}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : typed.trim() !== "" && members.data ? (
          <p className="mt-1.5 text-xs text-muted-foreground">No other member matches. Invite new people in Settings, Members.</p>
        ) : null}
      </div>
    </div>
  );
}
