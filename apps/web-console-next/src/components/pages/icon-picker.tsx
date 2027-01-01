"use client";

import * as React from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PAGE_EMOJI } from "@/lib/emoji";

/**
 * A page icon picker: a grid of common emoji, and Remove. The trigger is the
 * caller's (the page's big icon, or "Add icon").
 */
export function IconPicker({
  icon,
  onPick,
  children,
  open,
  onOpenChange,
}: {
  icon: string | null;
  onPick: (icon: string | null) => void;
  children: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent sheet align="start" className="w-[min(360px,calc(100vw-16px))] p-2" aria-label="Page icon">
        <div className="mb-1 flex h-7 items-center justify-between px-1">
          <span className="text-xs font-medium text-muted-foreground">Icon</span>
          {icon ? (
            <button
              type="button"
              onClick={() => {
                onPick(null);
                onOpenChange(false);
              }}
              className="h-6 rounded-sm px-1.5 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              Remove
            </button>
          ) : null}
        </div>
        <div className="grid grid-cols-8 gap-0.5 sm:grid-cols-10" role="listbox" aria-label="Emoji">
          {PAGE_EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              role="option"
              aria-selected={e === icon}
              aria-label={e}
              onClick={() => {
                onPick(e);
                onOpenChange(false);
              }}
              className="flex h-8 w-full items-center justify-center rounded-sm text-xl leading-none hover:bg-hover aria-selected:bg-selected"
            >
              {e}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
