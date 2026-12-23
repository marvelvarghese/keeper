"use client";

import * as React from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { daysOf, deletesSooner, KEEP, RETENTION_OPTIONS } from "@/lib/meetings/retention";
import { Field } from "./field";

/** KV-6: how long transcripts are kept. A shorter time asks first: it deletes what is already older. */
export function RetentionField({
  label,
  help,
  days,
  everyone = false,
  onChange,
}: {
  label: string;
  help: string;
  days: number | null;
  everyone?: boolean;
  onChange: (days: number | null) => void;
}) {
  const [asked, setAsked] = React.useState<number | null>(null);
  return (
    <Field label={label}>
      <Select
        value={days === null ? KEEP : String(days)}
        onValueChange={(value) => {
          const next = daysOf(value);
          if (deletesSooner(days, next)) setAsked(next);
          else onChange(next);
        }}
      >
        <SelectTrigger className="w-full max-w-[320px]" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {RETENTION_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="mt-1.5 text-sm text-muted-foreground">{help}</p>
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => (open ? undefined : setAsked(null))}
        title={asked === 1 ? "Delete transcripts after 1 day?" : `Delete transcripts after ${asked ?? ""} days?`}
        description={`${everyone ? "Everyone's transcripts" : "Your transcripts"} that are older are deleted within minutes and can't be brought back. The notes stay.`}
        confirmLabel="Delete older transcripts"
        onConfirm={() => onChange(asked)}
      />
    </Field>
  );
}
