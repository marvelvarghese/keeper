"use client";

import * as React from "react";
import { useFrame } from "@/components/app/frame-context";
import { workspaceAddress } from "@/lib/workspace";
import { Field } from "./field";

/**
 * Workspace: its name and its address. Both are read-only: membership has no
 * route that renames an organization or deletes one, so there is no field to
 * edit and no danger zone to offer.
 */
export function WorkspaceSection() {
  const { workspace } = useFrame();
  // The dialog only renders in the browser, so the host is known.
  const host = typeof window === "undefined" ? "" : window.location.host;
  return (
    <div className="space-y-6">
      <Field label="Name">
        <div className="break-words">{workspace.name}</div>
      </Field>
      <Field label="URL">
        <div className="break-all">{workspaceAddress(host, workspace.slug)}</div>
      </Field>
    </div>
  );
}
