"use client";

import * as React from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./dialog";
import { Button } from "./button";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The question, naming what is acted on: "Remove ada@example.com?" */
  title: string;
  /** One consequence sentence, when the title does not say it all. */
  description?: string;
  confirmLabel: string;
  /**
   * Runs on confirm. While a returned promise is pending the confirm button
   * shows its in-flight state and the dialog refuses to close; it closes
   * itself when the promise settles. Saying what went wrong is the caller's job.
   */
  onConfirm: () => void | Promise<void>;
}

/**
 * The question before something is removed. Focus starts on Cancel, the safe
 * answer, and returns to the control that asked.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
}: ConfirmDialogProps) {
  const [busy, setBusy] = React.useState(false);
  const cancelRef = React.useRef<HTMLButtonElement>(null);

  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent
        hideClose
        className="max-w-[340px]"
        // No description: tell Radix so, or it warns about a missing one.
        {...(description ? {} : { "aria-describedby": undefined })}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          cancelRef.current?.focus();
        }}
        onEscapeKeyDown={(e) => busy && e.preventDefault()}
        onPointerDownOutside={(e) => busy && e.preventDefault()}
      >
        <div className="space-y-1">
          <DialogTitle className="break-words text-sm">{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </div>
        <DialogFooter>
          <Button ref={cancelRef} variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" loading={busy} onClick={() => void confirm()}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
