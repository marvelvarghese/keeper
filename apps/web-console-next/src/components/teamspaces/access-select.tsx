"use client";

import type { TeamspaceAccessMode } from "@saas/contracts/pages";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ACCESS_OPTIONS } from "@/lib/teamspaces";

/** Open, Closed or Private. */
export function AccessSelect({
  value,
  onChange,
  disabled = false,
  describedBy,
  className,
}: {
  value: TeamspaceAccessMode;
  onChange: (value: TeamspaceAccessMode) => void;
  disabled?: boolean;
  describedBy?: string;
  className?: string;
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={(v) => onChange(v as TeamspaceAccessMode)}>
      <SelectTrigger aria-label="Access" aria-describedby={describedBy} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ACCESS_OPTIONS.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
