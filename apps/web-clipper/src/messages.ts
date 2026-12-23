// What the popup and the connect page's script ask the background worker,
// which alone has the token.

import type { SpokenName } from "@saas/contracts/meetings-names";

export interface Workspace {
  id: string;
  name: string;
  slug: string;
}
/** A page to save under; `id` null is the top level. */
export interface Place {
  id: string | null;
  title: string;
  icon?: string | null;
}

/** A page id of our choosing: asking again with the same one makes no second page. */
export const newPageId = (): string => `pg_${crypto.randomUUID().replace(/-/g, "")}`;

export type PopupRequest =
  | { type: "names" | "notice" }
  /** Before the browser asks: this one was clicked, and the other was on, or not. */
  | { type: "names-asked" | "notice-asked"; other: boolean }
  | { type: "names-set" | "notice-set" }
  | { type: "names-off" | "notice-off" }
  | { type: "state" }
  | { type: "connect" }
  | { type: "disconnect" }
  | { type: "places"; orgId: string; query: string }
  | { type: "save"; orgId: string; place: Place; title: string; url: string; body: string; id: string };

export type State = { connected: false } | { connected: true; workspaces: Workspace[]; orgId: string | null; places: Record<string, Place> };
export interface Saved {
  url: string;
  cut: boolean;
}

/** From the script on /clipper/connect. */
export type ConnectRequest = { type: "opened"; nonce: string } | { type: "token"; nonce: string; token: string };

/** What the script on a Meet page says when it is asked. */
export type MeetTabAnswer = { lost: boolean; spoken: SpokenName[] };
/** Asked of every Meet tab first, and nothing is read for it: whether it is at a call's address, and shows people. */
export interface MeetTabCall {
  call: boolean;
  people: boolean;
}
export type MeetTabRequest = { type: "meet-call" } | { type: "meet-names" };

/** KW-6, from the script on the app's pages: whether posting the notice is on, and to post it. */
export type NoticeRequest = { type: "notice-on" } | { type: "notice"; meetingId: string; text: string };

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string; signedOut?: true };
