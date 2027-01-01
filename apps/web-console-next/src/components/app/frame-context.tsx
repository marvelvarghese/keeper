"use client";

import * as React from "react";
import type { AuthUser } from "@saas/contracts/auth";
import type { PublicOrganization } from "@saas/contracts/membership";
import type { ChatScope } from "@saas/contracts/chat";
import type { ComposerDraft } from "@/components/capture/use-composer";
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
  /** KL-3: the composer with words already in it. */
  openComposer: (draft: ComposerDraft) => void;
  /** KH-3: the chat panel, and a question to ask in a new conversation at once. */
  openChat: (ask?: ChatAsk) => void;
  openSettings: (section?: SettingsSection, opts?: { focusInvite?: boolean }) => void;
  /** KZ-21: a phone's side menu, for a screen over the app; a guest has none. */
  openMenu?: () => void;
  /**
   * The top bar's two slots, for a screen to portal into: `title` (the
   * breadcrumb) and `actions` (quiet icon buttons on the right). Null until
   * the top bar has mounted.
   */
  topbar: { title: HTMLElement | null; actions: HTMLElement | null };
  /**
   * KS-8: set when the person is a guest here (not a member; pages were
   * shared with their email): the pages shared with them. The frame is then
   * the guest frame: the workspace's name, "Shared with you", and nothing
   * else. Null for a member.
   */
  guest: { pages: ReadonlyArray<{ id: string; title: string; icon: string | null; role: string }> } | null;
  /** KS-8: workspaces where the person is a guest only, for the switcher's "Guest" group. */
  guestWorkspaces: ReadonlyArray<{ orgId: string; name: string; slug: string; pages: ReadonlyArray<{ id: string }> }>;
}

export interface ChatAsk {
  question: string;
  scope: ChatScope;
}

const Ctx = React.createContext<Frame | null>(null);

/** `null` while the workspace is still loading: nothing below reads it then. */
export const FrameProvider = Ctx.Provider;

export function useFrame(): Frame {
  const frame = React.useContext(Ctx);
  if (!frame) throw new Error("useFrame must be used inside the app frame");
  return frame;
}
