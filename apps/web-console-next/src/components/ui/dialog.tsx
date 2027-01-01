"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useSheetPull } from "@/components/phone/use-sheet-pull";
import { cn } from "@/lib/cn";

export const Dialog = DialogPrimitive.Root;
export const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "sheet-veil fixed inset-0 z-50 bg-overlay data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = "DialogOverlay";

/** The quiet × in a dialog's corner. */
export function DialogCloseButton({ className }: { className?: string }) {
  return (
    <DialogPrimitive.Close
      className={cn(
        "inline-flex h-7 w-7 touch:h-10 touch:w-10 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected",
        className,
      )}
    >
      <X className="h-4 w-4" aria-hidden />
      <span className="sr-only">Close</span>
    </DialogPrimitive.Close>
  );
}

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    /** Leave the corner × out: the dialog has its own way to close. */
    hideClose?: boolean;
    /** On a phone a sheet at the foot, that a finger pulls down (KZ-21); false for one that has a shape of its own there. */
    sheet?: boolean;
  }
>(({ className, children, hideClose = false, sheet = true, ...props }, ref) => {
  const closer = React.useRef<HTMLButtonElement>(null);
  const pull = useSheetPull(() => closer.current?.click());
  const both = React.useCallback(
    (el: HTMLDivElement | null) => {
      if (sheet) pull(el);
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    [sheet, pull, ref],
  );
  return (
  <DialogPrimitive.Portal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={both}
      className={cn(
        sheet && "sheet",
        "fixed left-1/2 top-1/2 z-50 grid w-[calc(100vw-32px)] max-w-[400px] -translate-x-1/2 -translate-y-1/2 gap-4",
        // Never taller than the screen between the status bar and the home indicator.
        "max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-32px)] overflow-y-auto overscroll-contain",
        "rounded-lg bg-popover p-5 text-popover-foreground shadow-float focus:outline-none",
        "data-[state=closed]:animate-dialog-out data-[state=open]:animate-dialog-in",
        className,
      )}
      {...props}
    >
      {children}
      {hideClose ? null : <DialogCloseButton className={cn("absolute right-3 top-3", sheet && "sheet-x")} />}
      {sheet ? <DialogPrimitive.Close ref={closer} hidden tabIndex={-1} aria-hidden /> : null}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
  );
});
DialogContent.displayName = "DialogContent";

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("sheet-foot flex justify-end gap-2", className)} {...props} />;
}

export const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title ref={ref} className={cn("sheet-title text-base font-semibold", className)} {...props} />
));
DialogTitle.displayName = "DialogTitle";

export const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description ref={ref} className={cn("sheet-words text-sm text-muted-foreground", className)} {...props} />
));
DialogDescription.displayName = "DialogDescription";
