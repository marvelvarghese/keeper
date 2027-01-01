"use client";

// KS-8: the guest frame's sidebar (keeper-sharing design §4). A guest — a
// signed-in person who is not a member here but holds pages shared with
// their email — sees the workspace's name, "Shared with you" and those
// pages, and nothing else: no Pages, New page, Trash, Members or Invite.
// The app frame renders it in place of the member's sidebar
// (components/app/app-frame.tsx); the page screen runs as for a member, and
// the page's own access (view, comment, edit) decides what they can change.

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronsLeft, ChevronDown, ChevronsUpDown, FileText, LogOut } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { pageTitle } from "@/lib/page-tree";
import { pageIdFromPath, pagePath, workspaceHomePath } from "@/lib/routes";
import { useSignOut } from "@/lib/use-account";
import { useFrame } from "./frame-context";
import { JoinableWorkspaces } from "./joinable-workspaces";
import { WorkspaceSquare } from "./workspace-square";

const ROW =
  "menu-row flex h-[34px] w-full touch:h-11 touch:gap-3 touch:text-[15px] items-center gap-2.5 rounded-[10px] px-2.5 text-left text-sm font-semibold text-muted-foreground transition-colors hover:bg-[var(--sidebar-hover)] hover:text-foreground";
const ROW_CURRENT =
  "bg-[var(--sidebar-current)] text-foreground shadow-[0_0_0_1px_var(--sidebar-edge)] hover:bg-[var(--sidebar-current)]";

export function GuestSidebar({ onCollapse, onNavigate }: { onCollapse?: () => void; onNavigate?: () => void }) {
  const { workspace, guest } = useFrame();
  const pathname = usePathname() ?? "";
  const current = pageIdFromPath(pathname);
  const pages = guest?.pages ?? [];
  return (
    <div className="sidebar-scope group/sidebar flex h-full min-h-0 w-full flex-col">
      <div className="menu-top flex h-12 shrink-0 items-center gap-0.5 px-2.5 touch:h-14">
        <GuestSwitcher onNavigate={onNavigate} />
        {onCollapse ? (
          <Tooltip label="Close sidebar">
            <button
              type="button"
              onClick={onCollapse}
              aria-label="Close sidebar"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 max-md:hidden transition-[opacity,background-color] hover:bg-hover hover:text-foreground focus-visible:opacity-100 active:bg-selected group-hover/sidebar:opacity-100"
            >
              <ChevronsLeft className="h-4 w-4" aria-hidden />
            </button>
          </Tooltip>
        ) : null}
      </div>
      <nav
        aria-label={`Shared with you at ${workspace.name}`}
        className="menu-scroll scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-[calc(env(safe-area-inset-bottom)+8px)] pt-1"
      >
        <div className="menu-label flex h-[30px] items-center px-2.5 text-xs font-semibold text-muted-foreground touch:h-9">Shared with you</div>
        <ul className="space-y-px">
          {pages.map((p) => (
            <li key={p.id}>
              <Link
                href={pagePath(workspace.slug, p.id)}
                onClick={() => onNavigate?.()}
                aria-current={current === p.id ? "page" : undefined}
                className={cn(ROW, current === p.id && ROW_CURRENT)}
              >
                {p.icon ? (
                  <span className="w-[18px] shrink-0 text-center text-[15px] leading-none" aria-hidden>
                    {p.icon}
                  </span>
                ) : (
                  <FileText className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
                )}
                <span className={p.title.trim() ? "truncate" : "truncate text-faint"}>{pageTitle(p)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

/** The workspace's name, and a menu of the person's own workspaces, other guest ones, and Log out. */
function GuestSwitcher({ onNavigate }: { onNavigate: (() => void) | undefined }) {
  const router = useRouter();
  const { workspace, workspaces, guestWorkspaces, user } = useFrame();
  const signOut = useSignOut();
  const go = (path: string) => {
    onNavigate?.();
    router.push(path);
  };
  return (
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
          <DropdownMenuItem key={w.id} onSelect={() => go(workspaceHomePath(w.slug))}>
            <WorkspaceSquare name={w.name} />
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuLabel>Guest</DropdownMenuLabel>
        {guestWorkspaces.map((w) => (
          <DropdownMenuItem
            key={w.orgId}
            onSelect={() => {
              const first = w.pages[0];
              if (w.orgId !== workspace.id && first) go(pagePath(w.slug, first.id));
            }}
          >
            <WorkspaceSquare name={w.name} />
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
            {w.orgId === workspace.id ? <Check className="!text-foreground" aria-label="Current" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <JoinableWorkspaces go={go} />
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut aria-hidden />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
