"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, ChevronsUpDown, Download, LogOut, Plus, Settings, UserPlus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CREATE_WORKSPACE_PATH, pagePath, workspaceHomePath } from "@/lib/routes";
import { useSignOut } from "@/lib/use-account";
import { canManageMembers } from "@/lib/roles";
import { showsInstallRow } from "@/lib/install";
import { useFrame } from "./frame-context";
import { JoinableWorkspaces } from "./joinable-workspaces";
import { WorkspaceSquare } from "./workspace-square";
import { IosInstallSheet, promptInstall, useInstallState } from "./install-app";

/**
 * The top of the sidebar: the current workspace, and a menu of the others
 * with "Create workspace", "Settings", "Install app" (only where this browser
 * can install it, KN-5) and "Log out".
 */
export function WorkspaceSwitcher({ onNavigate }: { onNavigate: (() => void) | undefined }) {
  const router = useRouter();
  const { workspace, workspaces, guestWorkspaces, user, openSettings } = useFrame();
  const signOut = useSignOut();
  const install = useInstallState();
  const [iosSheet, setIosSheet] = React.useState(false);

  const go = (path: string) => {
    onNavigate?.();
    router.push(path);
  };

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger
        className="menu-space flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left transition-colors touch:h-11 hover:bg-hover active:bg-selected data-[state=open]:bg-hover"
        aria-label={`${workspace.name}, switch workspace`}
      >
        <WorkspaceSquare name={workspace.name} />
        <span className="min-w-0 truncate text-sm font-medium">{workspace.name}</span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-faint max-md:hidden" aria-hidden />
        <ChevronDown className="h-[18px] w-[18px] shrink-0 md:hidden" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[264px]">
        {user ? <DropdownMenuLabel>{user.email}</DropdownMenuLabel> : null}
        {workspaces.map((w) => (
          <DropdownMenuItem
            key={w.id}
            onSelect={() => {
              if (w.id !== workspace.id) go(workspaceHomePath(w.slug));
            }}
          >
            <WorkspaceSquare name={w.name} />
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
            {w.id === workspace.id ? <Check className="!text-foreground" aria-label="Current" /> : null}
          </DropdownMenuItem>
        ))}
        {/* KS-8: workspaces where pages were shared with the person, who is not a member there. */}
        {guestWorkspaces.length > 0 ? <DropdownMenuLabel>Guest</DropdownMenuLabel> : null}
        {guestWorkspaces.map((w) => (
          <DropdownMenuItem
            key={w.orgId}
            onSelect={() => {
              const first = w.pages[0];
              if (first) go(pagePath(w.slug, first.id));
            }}
          >
            <WorkspaceSquare name={w.name} />
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <JoinableWorkspaces go={go} />
        <DropdownMenuItem onSelect={() => go(CREATE_WORKSPACE_PATH)}>
          <Plus aria-hidden />
          Create workspace
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            onNavigate?.();
            openSettings("account");
          }}
        >
          <Settings aria-hidden />
          Settings
        </DropdownMenuItem>
        {canManageMembers(workspace.role) ? (
          <DropdownMenuItem
            onSelect={() => {
              onNavigate?.();
              openSettings("members", { focusInvite: true });
            }}
          >
            <UserPlus aria-hidden />
            Invite members
          </DropdownMenuItem>
        ) : null}
        {showsInstallRow(install) ? (
          <DropdownMenuItem
            onSelect={() => {
              if (install === "prompt") promptInstall();
              else setIosSheet(true);
            }}
          >
            <Download aria-hidden />
            Install app
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut aria-hidden />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <IosInstallSheet open={iosSheet} onOpenChange={setIosSheet} />
    </>
  );
}
