"use client";

import * as React from "react";
import { User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { useFrame } from "@/components/app/frame-context";
import { wrap, type ApiErrorBody } from "@/lib/api";
import {
  isEmail,
  memberRows,
  ownerCount,
  pendingInvitations,
  type MemberRow,
} from "@/lib/members";
import { initials } from "@/lib/profile";
import { useApiQuery, qk } from "@/lib/query";
import {
  canChangeRole,
  canManageMembers,
  canRemoveMember,
  grantableRoles,
  roleLabel,
  roleOptionsFor,
} from "@/lib/roles";
import { invitePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useMembers } from "@/lib/use-members";
import { guestRows, keysAfterSharingChange } from "@/lib/sharing";
import { useQueryClient } from "@tanstack/react-query";
import type { InvitationRole, PublicInvitation } from "@saas/contracts/membership";

/**
 * Members: who is in the workspace, what they may do, and who has been asked
 * to join.
 *
 * Everybody in the workspace sees the list, by name. What the signed-in
 * person may do to it follows from their role, which the API states on the
 * workspace (`workspace.role`): an owner or admin invites, changes roles,
 * removes members and sees pending invitations; nobody else is offered those
 * controls, and nothing is requested that would be refused.
 */
export function MembersSection({ focusInvite }: { focusInvite: boolean }) {
  const { workspace, user } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const orgId = workspace.id;

  const members = useMembers(orgId);
  const rows = React.useMemo(() => memberRows(members.data ?? [], user), [members.data, user]);
  const myRole = workspace.role;
  const manage = canManageMembers(myRole);

  // Pending invitations are an owner's and admin's to see; the list is read
  // whole (it holds answered invitations too, so "pending" may be past a page).
  const invitations = useApiQuery(
    qk.invitations(orgId),
    () => wrap(() => client.memberships.listAllInvitations(orgId)),
    { enabled: manage },
  );
  const pending = React.useMemo(() => pendingInvitations(invitations.data ?? []), [invitations.data]);

  const [removing, setRemoving] = React.useState<MemberRow | null>(null);
  const [changing, setChanging] = React.useState<string | null>(null);

  const changeRole = async (row: MemberRow, role: string) => {
    if (role === row.role) return;
    setChanging(row.id);
    const r = await wrap(() => client.memberships.updateMemberRole(orgId, row.id, { role }));
    setChanging(null);
    if (!r.ok) {
      toast(mutationError(r.error, "Couldn't change the role"));
      return;
    }
    members.reload();
  };

  const remove = async (row: MemberRow) => {
    const r = await wrap(() => client.memberships.removeMember(orgId, row.id));
    if (!r.ok) {
      toast(mutationError(r.error, "Couldn't remove the member"));
      return;
    }
    members.reload();
  };

  const revoke = async (invitation: PublicInvitation) => {
    const r = await wrap(() => client.memberships.revokeInvitation(orgId, invitation.id));
    if (!r.ok) {
      toast(mutationError(r.error, "Couldn't revoke the invitation"));
      return;
    }
    invitations.reload();
  };

  if (members.loading || (!members.data && !members.error)) {
    return (
      <div aria-busy>
        <Skeleton className="h-9 w-full" />
        <div className="mt-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex h-11 items-center gap-3">
              <Skeleton className="h-6 w-6 rounded-full" />
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="ml-auto h-3.5 w-14" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!members.data) {
    return (
      <div>
        <p className="text-muted-foreground">Couldn&apos;t load members.</p>
        <Button variant="secondary" className="mt-3" onClick={members.reload}>
          Try again
        </Button>
      </div>
    );
  }

  const owners = ownerCount(rows);

  return (
    <div>
      {manage ? (
        <InviteForm
          orgId={orgId}
          roles={grantableRoles(myRole)}
          autoFocus={focusInvite}
          onInvited={invitations.reload}
        />
      ) : null}

      <ul className="mt-5">
        {rows.map((row) => {
          const input = { actorRole: myRole, targetRole: row.role, isSelf: row.isSelf, ownerCount: owners };
          return (
            <li key={row.id} className="flex h-11 items-center gap-3">
              <span
                aria-hidden
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-selected text-[10px] font-semibold"
              >
                {row.displayName || row.email ? (
                  initials(row.displayName, row.email)
                ) : (
                  <User className="h-3.5 w-3.5 text-muted-foreground" />
                )}
              </span>
              <span className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className={row.nameIsId ? "truncate font-mono text-[13px]" : "truncate"} title={row.name}>
                  {row.name}
                </span>
                {row.detail ? (
                  <span className="hidden truncate text-muted-foreground sm:inline">{row.detail}</span>
                ) : null}
              </span>
              {canChangeRole(input) ? (
                <Select
                  value={row.role ?? undefined}
                  disabled={changing === row.id}
                  onValueChange={(role) => void changeRole(row, role)}
                >
                  <SelectTrigger quiet aria-label={`Role of ${row.name}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    {roleOptionsFor(myRole, row.role).map((role) => (
                      <SelectItem key={role} value={role}>
                        {roleLabel(role)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="shrink-0 px-2 text-muted-foreground">
                  {row.role ? roleLabel(row.role) : ""}
                </span>
              )}
              {/* The column keeps its width when there is nothing to offer. */}
              <span className="flex h-7 w-7 shrink-0">
                {canRemoveMember(input) ? (
                  <Tooltip label="Remove">
                    <Button
                      variant="quiet"
                      size="icon"
                      aria-label={`Remove ${row.name}`}
                      className="hover:text-destructive-strong"
                      onClick={() => setRemoving(row)}
                    >
                      <X aria-hidden />
                    </Button>
                  </Tooltip>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>

      {pending.length > 0 ? (
        <>
          <h3 className="mt-6 text-xs font-medium text-muted-foreground">Invited</h3>
          <ul className="mt-1">
            {pending.map((invitation) => (
              <li key={invitation.id} className="flex h-11 items-center gap-3">
                <span className="min-w-0 flex-1 truncate" title={invitation.email}>
                  {invitation.email}
                </span>
                <span className="shrink-0 text-muted-foreground">{roleLabel(invitation.role)}</span>
                <RevokeButton email={invitation.email} onRevoke={() => revoke(invitation)} />
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {/* KS-8: people pages were shared with by email, for owners and admins (the API answers 404 to others). */}
      {manage ? <GuestsList orgId={orgId} /> : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={`Remove ${removing?.name ?? "this member"}?`}
        description="They lose access to this workspace, including pages shared with their email. API keys they made stop working."
        confirmLabel="Remove"
        onConfirm={() => (removing ? remove(removing) : undefined)}
      />
    </div>
  );
}

/** KS-8: each guest's email, how many pages they hold, and Remove (which ends all of them). */
function GuestsList({ orgId }: { orgId: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const guests = useApiQuery(qk.guests(orgId), () => wrap(async () => (await client.sharing.guests(orgId)).guests));
  const [removing, setRemoving] = React.useState<string | null>(null);
  const rows = guestRows(guests.data ?? []);
  if (rows.length === 0) return null;
  return (
    <>
      <h3 className="mt-6 text-xs font-medium text-muted-foreground">Guests</h3>
      <ul className="mt-1">
        {rows.map((guest) => (
          <li key={guest.email} className="flex h-11 items-center gap-3">
            <span className="min-w-0 flex-1 truncate" title={guest.email}>
              {guest.email}
            </span>
            <span className="shrink-0 text-muted-foreground">{guest.pages}</span>
            <Button variant="quiet" size="sm" aria-label={`Remove ${guest.email}`} onClick={() => setRemoving(guest.email)}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={`Remove ${removing ?? "this guest"}?`}
        description="They lose access to every page shared with them here."
        confirmLabel="Remove"
        onConfirm={async () => {
          if (!removing) return;
          const r = await wrap(() => client.sharing.removeGuest(orgId, removing));
          if (!r.ok) toast("Couldn't remove the guest");
          guests.reload();
          // (review) Share dialogs opened again must not list the removed guest.
          await Promise.all(keysAfterSharingChange(orgId).map((queryKey) => qc.invalidateQueries({ queryKey })));
        }}
      />
    </>
  );
}

/** One line for a refused change: the API's own sentence when it has one worth showing. */
function mutationError(error: ApiErrorBody, fallback: string): string {
  // "Cannot remove the last active owner", a member limit: the reason is the message.
  return error.code === "precondition_failed" && error.message ? error.message : fallback;
}

function RevokeButton({ email, onRevoke }: { email: string; onRevoke: () => Promise<void> }) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Button
      variant="quiet"
      size="sm"
      aria-label={`Revoke the invitation to ${email}`}
      loading={busy}
      onClick={async () => {
        setBusy(true);
        await onRevoke();
        setBusy(false);
      }}
    >
      Revoke
    </Button>
  );
}

function InviteForm({
  orgId,
  roles,
  autoFocus,
  onInvited,
}: {
  orgId: string;
  /** The roles this person may give, highest first. */
  roles: readonly string[];
  /** Start with the cursor in the email field ("Invite members" in the sidebar). */
  autoFocus: boolean;
  onInvited: () => void;
}) {
  const { client } = useSession();
  const { toast } = useToast();
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState(roles.includes("builder") ? "builder" : (roles[0] ?? "viewer"));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // The form mounts after the members have loaded, which is after the dialog
  // has placed its own first focus: so the cursor is moved here, once.
  const inputRef = React.useRef<HTMLInputElement>(null);
  const wantsFocus = React.useRef(autoFocus);
  React.useEffect(() => {
    if (wantsFocus.current) inputRef.current?.focus();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!isEmail(address)) {
      setError("Enter a valid email address.");
      return;
    }
    setBusy(true);
    setError(null);
    const r = await wrap(() =>
      client.memberships.createInvitation(orgId, { email: address, role: role as InvitationRole }),
    );
    setBusy(false);
    if (!r.ok) {
      setError(mutationError(r.error, "Couldn't send the invitation. Try again."));
      return;
    }
    setEmail("");
    // An API running with debug delivery sends no email and returns the token
    // instead: put the link the email would have carried on the clipboard, so
    // the invitation can still be handed over.
    const token = r.data.delivery?.token;
    const copied = token
      ? await navigator.clipboard
          ?.writeText(`${window.location.origin}${invitePath(token)}`)
          .then(() => true, () => false)
      : false;
    toast(copied ? "Invite link copied" : `Invited ${address}`);
    onInvited();
  };

  return (
    <form onSubmit={submit} noValidate>
      <div className="flex flex-wrap gap-2">
        <Input
          ref={inputRef}
          type="email"
          name="invite-email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label="Email to invite"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "invite-error" : undefined}
          placeholder="Email"
          className="min-w-[120px] flex-1"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (error) setError(null);
          }}
        />
        <Select value={role} onValueChange={setRole}>
          <SelectTrigger className="h-9 w-[112px]" aria-label="Role">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {roles.map((r) => (
              <SelectItem key={r} value={r}>
                {roleLabel(r)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="submit" className="h-9" loading={busy}>
          Invite
        </Button>
      </div>
      {error ? (
        <p id="invite-error" role="alert" className="mt-2 text-sm text-destructive-strong">
          {error}
        </p>
      ) : null}
    </form>
  );
}
