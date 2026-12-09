import * as React from "react";

/** A labelled setting: the label above, the control or value under it. */
export function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="block text-xs font-medium text-muted-foreground">
          {label}
        </label>
      ) : (
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
      )}
      <div className="mt-1.5">{children}</div>
    </div>
  );
}
