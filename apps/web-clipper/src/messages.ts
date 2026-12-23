// What the popup and the connect page's script ask the background worker,
// which alone has the token.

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

/** KW-6, from the script on the app's pages: whether posting the notice is on, and to post it. */
export type NoticeRequest = { type: "notice-on" } | { type: "notice"; meetingId: string; text: string };

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string; signedOut?: true };
