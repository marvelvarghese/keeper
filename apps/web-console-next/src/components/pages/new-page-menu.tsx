"use client";

// KR-7: the small chevron beside "New page" and the sidebar's +. It opens a
// menu: "Empty page", then the workspace's templates by icon and title;
// choosing one makes the page from it and opens the copy. With no templates
// there is nothing to choose, and no chevron.

import * as React from "react";
import { ChevronDown, FileText, Plus } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { EMPTY_PAGE_LABEL, templateMenuRows } from "@/lib/templates";
import { useTemplateActions, useTemplates } from "./use-templates";

export function NewPageChevron({
  onEmpty,
  parentId = null,
  className,
  label = "New page from a template",
  onMade,
}: {
  /** What "Empty page" does: the same as the button beside the chevron. */
  onEmpty: () => void;
  /** Where a page from a template goes; the top level by default. */
  parentId?: string | null;
  className?: string;
  label?: string;
  /** Called once a page was made from a template (the sidebar closes its drawer). */
  onMade?: (() => void) | undefined;
}) {
  const { workspace } = useFrame();
  const templates = useTemplates(workspace.id);
  const actions = useTemplateActions(workspace.id, workspace.slug);
  const rows = templateMenuRows(templates.data);
  if (rows.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={actions.busy}
          className={cn(
            "inline-flex items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover disabled:opacity-40",
            className,
          )}
        >
          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[300px]">
        <DropdownMenuItem onSelect={onEmpty}>
          <Plus aria-hidden />
          {EMPTY_PAGE_LABEL}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Templates</DropdownMenuLabel>
        {rows.map((row) => (
          <DropdownMenuItem
            key={row.id}
            onSelect={() => {
              void actions.fromTemplate(row.id, parentId).then((page) => {
                if (page) onMade?.();
              });
            }}
          >
            {row.icon ? (
              <span className="w-4 shrink-0 text-center text-[13px] leading-none" aria-hidden>
                {row.icon}
              </span>
            ) : (
              <FileText aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate">{row.title}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
