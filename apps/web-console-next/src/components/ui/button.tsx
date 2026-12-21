"use client";

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * Three buttons: primary (the accent fill), secondary (a border, nothing
 * else) and quiet (no border, a hover fill). `destructive` is the primary
 * button of a confirmation that removes something.
 */
const buttonVariants = cva(
  "inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80",
        secondary: "border border-input bg-transparent text-foreground hover:bg-hover active:bg-selected",
        quiet: "text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected",
        destructive:
          "bg-destructive-strong text-destructive-foreground hover:bg-destructive-strong/90 active:bg-destructive-strong/80",
        // Ink, so it is underlined to read as a link (KP-12).
        link: "h-auto rounded-sm px-0 font-semibold text-primary underline decoration-input underline-offset-[3px] hover:decoration-foreground",
      },
      // On a touch screen (KG-18) every size grows toward a 44pt target.
      size: {
        default: "h-8 px-3 touch:h-10 touch:px-4",
        sm: "h-7 px-2 touch:h-9 touch:px-3",
        lg: "h-9 px-4 touch:h-11",
        icon: "h-7 w-7 touch:h-10 touch:w-10",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /**
   * Show a leading spinner and disable the button while an async action runs.
   * Ignored when `asChild` (Slot accepts a single child).
   */
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, disabled, children, type, ...props }, ref) => {
    const classes = cn(buttonVariants({ variant, size }), className);
    // Radix `Slot` runs `React.Children.only`, so under `asChild` the child is
    // passed through alone: a `{cond ? <Spinner/> : null}` sibling, even a
    // null one, would make it throw.
    if (asChild) {
      return (
        <Slot ref={ref} className={classes} {...props}>
          {children}
        </Slot>
      );
    }
    return (
      <button
        ref={ref}
        type={type ?? "button"}
        className={classes}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {loading ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {children}
      </button>
    );
  },
);
Button.displayName = "Button";
