"use client";

import * as React from "react";
import type { AuthUser } from "@saas/contracts/auth";
import type { PublicOrganization } from "@saas/contracts/membership";
import type { SettingsSection } from "@/lib/settings-link";

/**
 * What every screen inside the frame can count on: the workspace in the
 * address (its `id` is what the API takes), the person's other workspaces,
 * the person once their profile has loaded, and the frame's own doors.
 */
export interface Frame {
  workspace: PublicOrganization;
  workspaces: PublicOrganization[];
  user: AuthUser | null;
  openSearch: () => void;
  /** New note (KP-10): the composer, over any screen. */
  openCapture: () => void;
  openSettings: (section?: SettingsSection, opts?: { focusInvite?: boolean }) => void;
  /**
   * The top bar's two slots, for a screen to portal into: `title` (the
   * breadcrumb) and `actions` (quiet icon buttons on the right). Null until
   * the top bar has mounted.
   */
  topbar: { title: HTMLElement | null; actions: HTMLElement | null };
}

const Ctx = React.createContext<Frame | null>(null);

/** `null` while the workspace is still loading: nothing below reads it then. */
export const FrameProvider = Ctx.Provider;

export function useFrame(): Frame {
  const frame = React.useContext(Ctx);
  if (!frame) throw new Error("useFrame must be used inside the app frame");
  return frame;
}
