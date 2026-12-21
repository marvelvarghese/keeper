"use client";

import * as React from "react";
import { Command } from "cmdk";
import { cn } from "@/lib/cn";

export const CommandRoot = React.forwardRef<
  React.ElementRef<typeof Command>,
  React.ComponentPropsWithoutRef<typeof Command>
>(({ className, ...props }, ref) => (
  <Command ref={ref} className={cn("flex w-full flex-col overflow-hidden", className)} {...props} />
));
CommandRoot.displayName = "CommandRoot";

export const CommandInput = React.forwardRef<
  React.ElementRef<typeof Command.Input>,
  React.ComponentPropsWithoutRef<typeof Command.Input>
>(({ className, ...props }, ref) => (
  <Command.Input
    ref={ref}
    className={cn(
      "h-[52px] w-full min-w-0 bg-transparent text-[21px] font-medium outline-none placeholder:font-normal placeholder:text-faint disabled:cursor-not-allowed disabled:opacity-50",
      className,
    )}
    {...props}
  />
));
CommandInput.displayName = "CommandInput";

export const CommandList = React.forwardRef<
  React.ElementRef<typeof Command.List>,
  React.ComponentPropsWithoutRef<typeof Command.List>
>(({ className, ...props }, ref) => (
  <Command.List
    ref={ref}
    className={cn("scrollbar-thin max-h-[min(440px,52dvh)] overflow-y-auto overflow-x-hidden px-2 py-1.5", className)}
    {...props}
  />
));
CommandList.displayName = "CommandList";

export const CommandEmpty = React.forwardRef<
  React.ElementRef<typeof Command.Empty>,
  React.ComponentPropsWithoutRef<typeof Command.Empty>
>(({ className, ...props }, ref) => (
  <Command.Empty ref={ref} className={cn("px-3 py-6 text-center text-sm text-muted-foreground", className)} {...props} />
));
CommandEmpty.displayName = "CommandEmpty";

export const CommandItem = React.forwardRef<
  React.ElementRef<typeof Command.Item>,
  React.ComponentPropsWithoutRef<typeof Command.Item>
>(({ className, ...props }, ref) => (
  <Command.Item
    ref={ref}
    className={cn(
      "flex min-h-11 cursor-default select-none items-center gap-3.5 rounded-xl px-3.5 py-2 text-base font-semibold outline-none",
      "aria-selected:bg-selected data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-40",
      "[&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
      className,
    )}
    {...props}
  />
));
CommandItem.displayName = "CommandItem";
