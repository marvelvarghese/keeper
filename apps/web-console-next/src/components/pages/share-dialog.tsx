"use client";

// KS-8: "Share" in the page's top bar (keeper-sharing design §4). A 400px
// popover with two tabs: Share (invite a member or an email at a role, and
// the list of who has access and why) and Publish (KS-10: publish to web).
//
// The list's rows and which menu each one gets are src/lib/sharing.ts; this
// file draws them and sends the changes (`client.pages.grant`, `revokeGrant`,
// `restrict`, `unrestrict`).

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Link2 } from "lucide-react";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { WorkspaceSquare } from "@/components/app/workspace-switcher";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useMembers } from "@/lib/use-members";
import {
  ACCESS_ROLES,
  accessRows,
  invitee,
  keysAfterSharingChange,
  restrictedHere,
  roleLabel,
  ROLE_LABELS,
  shareErrorMessage,
  suggestMembers,
  workspaceChange,
  type AccessRole,
  type AccessRow,
  type Principal,
  type ShareMember,
  type WorkspaceValue,
} from "@/lib/sharing";
import { usePageAccess } from "./use-sharing";
import { PublishPanel } from "./publish-panel";

type Tab = "share" | "publish";

/** The top bar's Share button and its popover. */
export function ShareButton({ page }: { page: PublicPage }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-8 items-center rounded-sm px-2 text-sm font-medium text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected data-[state=open]:bg-hover md:h-7 touch:h-10"
        >
          Share
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(400px,calc(100vw-16px))]" aria-label="Share">
        {open ? <ShareDialog page={page} /> : null}
      </PopoverContent>
    </Popover>
  );
}

function ShareDialog({ page }: { page: PublicPage }) {
  const [tab, setTab] = React.useState<Tab>("share");
  return (
    <div className="flex flex-col">
      <div role="tablist" aria-label="Share or publish" className="flex gap-1 border-b px-2 pt-1.5">
        {(["share", "publish"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn(
              "-mb-px border-b-2 border-transparent px-2 pb-2 pt-1 text-sm text-muted-foreground hover:text-foreground",
              tab === t && "border-foreground text-foreground",
            )}
          >
            {t === "share" ? "Share" : "Publish"}
          </button>
        ))}
      </div>
      {tab === "share" ? <ShareTab page={page} /> : <PublishTab page={page} />}
    </div>
  );
}

/** KS-10: Publish to web; the controls only for someone who may share (full access, a member). */
function PublishTab({ page }: { page: PublicPage }) {
  const { workspace, guest } = useFrame();
  const access = usePageAccess(workspace.id, page.id);
  return (
    <div role="tabpanel" className="px-3">
      <PublishPanel page={page} canPublish={access.data?.canShare === true && guest === null && page.kind === "page"} />
    </div>
  );
}

function errorOf(err: unknown): string {
  const e = err as { status?: number; code?: string };
  return shareErrorMessage(e.status ?? 0, e.code);
}

function ShareTab({ page }: { page: PublicPage }) {
  const { workspace, guest } = useFrame();
  const orgId = workspace.id;
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const access = usePageAccess(orgId, page.id);
  // A guest cannot list the workspace's members (the API answers 404 to them).
  const membersQ = useMembers(orgId, !guest);
  const members = React.useMemo<ShareMember[]>(
    () =>
      (membersQ.data ?? [])
        .filter((m) => m.subjectType === "user" && m.status === "active")
        .map((m) => ({
          userId: m.subjectId,
          name: (m.displayName ?? "").trim() || (m.email ?? "").trim() || "A member",
          email: m.email ?? null,
        })),
    [membersQ.data],
  );

  const [error, setError] = React.useState<string | null>(null);
  const [inviteLink, setInviteLink] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const refresh = React.useCallback(async () => {
    // The page's access, everything listed by it (the tree, Shared), and the guests list.
    await Promise.all(keysAfterSharingChange(orgId).map((queryKey) => qc.invalidateQueries({ queryKey })));
  }, [qc, orgId]);

  const run = React.useCallback(
    async (fn: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        await refresh();
        return true;
      } catch (err) {
        setError(errorOf(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const grant = (principal: Principal, role: AccessRole) =>
    run(async () => {
      const res = await client.pages.grant(orgId, page.id, principal, role);
      if (res.inviteLink) setInviteLink(res.inviteLink);
    });

  const data = access.data;
  const rows = data ? accessRows(data, workspace.name, members, { guest: guest !== null }) : [];
  const canShare = data?.canShare === true;

  const onWorkspace = (row: AccessRow, next: WorkspaceValue) => {
    if (!data) return;
    const change = workspaceChange(row, restrictedHere(data), next);
    if (!change) return;
    if (change.kind === "restrict") void run(() => client.pages.restrict(orgId, page.id));
    else if (change.kind === "unrestrict") void run(() => client.pages.unrestrict(orgId, page.id));
    else if (change.kind === "revoke") void run(() => client.pages.revokeGrant(orgId, page.id, change.grantId));
    else void grant({ workspace: true }, change.role);
  };

  const onPerson = (row: AccessRow, next: WorkspaceValue | "remove") => {
    if (!row.principal || "workspace" in row.principal) return;
    if (next === "remove") {
      if (row.grantId) void run(() => client.pages.revokeGrant(orgId, page.id, row.grantId!));
      return;
    }
    if (next === "none" || next === "inherit" || next === row.value) return;
    void grant(row.principal, next);
  };

  const copy = (text: string, done: string) => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => toast(done))
      .catch(() => toast("Couldn't copy the link"));
  };

  return (
    <div role="tabpanel" className="flex flex-col">
      {canShare ? (
        <InviteForm
          members={members}
          access={data ?? null}
          busy={busy}
          onInvite={grant}
          onError={setError}
        />
      ) : null}
      {error ? (
        <p role="alert" className="px-3 pt-2 text-xs text-destructive-strong">
          {error}
        </p>
      ) : null}
      {inviteLink ? (
        <div className="mx-3 mt-2 flex items-center gap-2 rounded-sm bg-hover px-2 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate text-muted-foreground" title={inviteLink}>
            {inviteLink}
          </span>
          <button
            type="button"
            aria-label="Copy the invite link"
            onClick={() => copy(inviteLink, "Invite link copied")}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-selected hover:text-foreground"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ) : null}
      <div className="scrollbar-thin max-h-[min(320px,50dvh)] overflow-y-auto p-1.5 pt-2">
        {access.isLoading ? (
          <div aria-busy className="space-y-2 p-1.5">
            {[140, 110, 160].map((w) => (
              <div key={w} className="flex items-center gap-2">
                <Skeleton className="h-6 w-6 rounded-full" />
                <Skeleton className="h-3" style={{ width: w }} />
              </div>
            ))}
          </div>
        ) : access.error ? (
          <p className="px-1.5 py-4 text-center text-sm text-faint">Couldn&apos;t load who has access</p>
        ) : (
          <ul aria-label="Who has access" className="space-y-px">
            {rows.map((row) => (
              <li key={row.key} className="flex min-h-9 items-center gap-2 rounded-sm px-1.5 py-1">
                {row.kind === "workspace" ? (
                  <WorkspaceSquare name={workspace.name} className="h-6 w-6" />
                ) : (
                  <span
                    aria-hidden
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-selected text-xs font-semibold text-foreground"
                  >
                    {(row.label.trim()[0] ?? "?").toUpperCase()}
                  </span>
                )}
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-sm">{row.label}</span>
                  {row.detail || row.from ? (
                    <span className="block truncate text-xs text-faint">{[row.detail, row.from].filter(Boolean).join(" · ")}</span>
                  ) : null}
                </span>
                <RoleControl
                  row={row}
                  disabled={busy}
                  slug={workspace.slug}
                  onChoose={(next) => (row.kind === "workspace" ? onWorkspace(row, next as WorkspaceValue) : onPerson(row, next))}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex items-center justify-between border-t px-3 py-2">
        <span className="text-xs text-faint">{data && !canShare ? "Only people with full access can change this" : ""}</span>
        <Button
          size="sm"
          variant="quiet"
          onClick={() => copy(`${window.location.origin}${pagePath(workspace.slug, page.id)}`, "Link copied")}
        >
          <Link2 aria-hidden />
          Copy link
        </Button>
      </div>
    </div>
  );
}

/** The role on a row's right: a menu to change it, where it is inherited from, or plain text. */
function RoleControl({
  row,
  disabled,
  slug,
  onChoose,
}: {
  row: AccessRow;
  disabled: boolean;
  slug: string;
  onChoose: (next: WorkspaceValue | "remove") => void;
}) {
  const trigger =
    "inline-flex h-7 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover disabled:opacity-40 touch:h-9";
  if (row.menu.kind === "none") return <span className="shrink-0 px-1.5 text-xs text-faint">{roleLabel(row.value)}</span>;
  const menu = row.menu;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={trigger} disabled={disabled} aria-label={`${row.label}: ${roleLabel(row.value)}`}>
        {roleLabel(row.value)}
        <ChevronDown className="h-3 w-3" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[232px]">
        {menu.kind === "inherited" ? (
          <>
            <DropdownMenuLabel className="whitespace-normal font-normal text-faint [text-overflow:clip]">
              Inherited from {menu.fromTitle}. Change it there.
            </DropdownMenuLabel>
            <DropdownMenuItem asChild>
              <Link href={pagePath(slug, menu.fromPageId)}>Open {menu.fromTitle}</Link>
            </DropdownMenuItem>
          </>
        ) : (
          <>
            {menu.options.map((option) => (
              <DropdownMenuItem
                key={option}
                role="menuitemradio"
                aria-checked={row.value === option}
                onSelect={() => onChoose(option)}
              >
                <span className="flex-1">{roleLabel(option)}</span>
                {row.value === option ? <Check className="!text-foreground" aria-label="Current" /> : null}
              </DropdownMenuItem>
            ))}
            {menu.remove ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem destructive onSelect={() => onChoose("remove")}>
                  Remove
                </DropdownMenuItem>
              </>
            ) : null}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Email or name", member suggestions, the role menu and Invite. */
function InviteForm({
  members,
  access,
  busy,
  onInvite,
  onError,
}: {
  members: ShareMember[];
  access: Parameters<typeof suggestMembers>[2];
  busy: boolean;
  onInvite: (principal: { userId: string } | { email: string }, role: AccessRole) => Promise<boolean>;
  onError: (message: string | null) => void;
}) {
  const [text, setText] = React.useState("");
  const [picked, setPicked] = React.useState<ShareMember | null>(null);
  const [role, setRole] = React.useState<AccessRole>("edit");
  const suggestions = picked ? [] : suggestMembers(text, members, access);

  const submit = async () => {
    const who = invitee(text, picked, members);
    if ("error" in who) {
      onError(who.error);
      return;
    }
    if (await onInvite(who.principal, role)) {
      setText("");
      setPicked(null);
    }
  };

  return (
    <div className="relative px-3 pt-3">
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Input
          autoFocus
          aria-label="Email or name"
          placeholder="Email or name"
          value={picked ? picked.name : text}
          onChange={(e) => {
            setPicked(null);
            setText(e.target.value);
            onError(null);
          }}
          className="h-8 flex-1"
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover touch:h-10"
            aria-label={`Role: ${ROLE_LABELS[role]}`}
          >
            {ROLE_LABELS[role]}
            <ChevronDown className="h-3 w-3" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {ACCESS_ROLES.map((r) => (
              <DropdownMenuItem key={r} role="menuitemradio" aria-checked={r === role} onSelect={() => setRole(r)}>
                <span className="flex-1">{ROLE_LABELS[r]}</span>
                {r === role ? <Check className="!text-foreground" aria-label="Current" /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button type="submit" size="sm" loading={busy} disabled={!text.trim() && !picked}>
          Invite
        </Button>
      </form>
      {suggestions.length > 0 ? (
        <ul
          aria-label="Members"
          className="absolute inset-x-3 top-full z-10 mt-1 space-y-px rounded-md bg-popover p-1 shadow-float"
        >
          {suggestions.map((m) => (
            <li key={m.userId}>
              <button
                type="button"
                onClick={() => setPicked(m)}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-hover"
              >
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                {m.email && m.email !== m.name ? <span className="truncate text-xs text-faint">{m.email}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
