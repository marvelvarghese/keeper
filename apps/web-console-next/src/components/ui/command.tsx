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
      "h-12 w-full min-w-0 bg-transparent text-base outline-none disabled:cursor-not-allowed disabled:opacity-50",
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
    className={cn("scrollbar-thin max-h-[min(420px,50dvh)] overflow-y-auto overflow-x-hidden p-1", className)}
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
      "flex h-8 touch:h-11 touch:text-[15px] cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none",
      "aria-selected:bg-hover data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-40",
      "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-faint",
      className,
    )}
    {...props}
  />
));
CommandItem.displayName = "CommandItem";
