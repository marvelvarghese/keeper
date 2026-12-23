/** KX-6: meeting notes posted to a Slack channel. */

import type { NotePostScope, NotePostsPaused, PublicNotePost } from "@saas/contracts/note-posts";

/** The key of a meeting's series, or null when it is not one of a series. */
export function seriesKeyOf(event: { provider: string; seriesId?: string | null | undefined } | null | undefined): string | null {
  return event?.seriesId ? `${event.provider}:${event.seriesId}` : null;
}

export const scopeKey = (scope: NotePostScope) => ("series" in scope ? scope.series : scope.teamspace);

/** Why nothing is posted for now. */
export const pausedText = (paused: NotePostsPaused, channel: string) =>
  paused === "channel" ? `Paused: ${channel} has a new webhook, so other people may read it now.` : `Paused: this teamspace is less open than when ${channel} was chosen.`;

/** What became of one post. */
export function notePostText(post: Pick<PublicNotePost, "status" | "error">): string {
  const why = post.error ? `: ${post.error}` : "";
  switch (post.status) {
    case "sent":
      return "Posted";
    case "failed":
      return `Failed${why}`;
    case "skipped":
      return `Skipped${why}`;
    default:
      return post.error ? `Trying again${why}` : "Being posted";
  }
}
