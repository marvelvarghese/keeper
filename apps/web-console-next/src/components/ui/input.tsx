"use client";

import * as React from "react";
import { cn } from "@/lib/cn";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = "text", ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        // 16px text under 768px, so iOS does not zoom the page on focus.
        "flex h-9 w-full min-w-0 touch:h-11 rounded-sm border border-input bg-transparent px-2.5 text-base text-foreground transition-[border-color,box-shadow] md:text-sm",
        "focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35",
        "aria-[invalid=true]:border-destructive aria-[invalid=true]:focus-visible:ring-destructive/30",
        // Disabled keeps the input's own surface and shows its value, dimmed, in
        // both themes (globals.css undoes the browser's disabled/autofill fill).
        "disabled:cursor-not-allowed disabled:bg-transparent disabled:text-foreground disabled:opacity-60",
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = "Input";
