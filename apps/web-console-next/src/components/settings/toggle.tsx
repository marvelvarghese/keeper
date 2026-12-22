"use client";

import * as React from "react";

/** A setting that is on or off, what it does, and what belongs under it. */
export function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  const hintId = React.useId();
  return (
    <div className="border-b py-3">
      <label className="flex items-start justify-between gap-6">
        <span className="min-w-0">
          <span className="block text-sm">{label}</span>
          <span id={hintId} className="block text-sm text-muted-foreground">
            {hint}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-describedby={hintId}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.currentTarget.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-foreground"
        />
      </label>
      {children}
    </div>
  );
}
