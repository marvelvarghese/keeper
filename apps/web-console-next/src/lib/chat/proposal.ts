// A proposal of the chat (keeper-chat KH-4) in words, without React.

import type { ChatPart, ChatProposalOutcome, ChatProposalPart } from "@saas/contracts/chat";

export const proposalsOf = (parts: readonly ChatPart[]): ChatProposalPart[] => parts.filter((p) => p.type === "proposal");

/** What it would do, up to the name of what it is about, which follows. */
export function proposalTitle({ change, state }: ChatProposalPart, teamspace: string | null = null): string {
  switch (change.kind) {
    case "append":
      return "Add to the end of";
    case "replace_blocks":
      return "Change a part of";
    case "create_page":
      if (state === "applied") return "New page";
      if (change.parentId) return "New page in";
      if (change.teamspaceId) return `New page at the top of ${teamspace ?? "a teamspace"}`;
      return "New page at the top of the workspace, which everyone in it can open";
    case "add_rows":
      return change.rows.length === 1 ? "Add a row to" : `Add ${change.rows.length} rows to`;
    case "update_rows":
      return change.rows.length === 1 ? "Change a row of" : `Change ${change.rows.length} rows of`;
  }
}

/** Who from outside the workspace could read what is written there, when anyone could. */
export function proposalReaders({ change }: ChatProposalPart): string | null {
  if (change.openTo?.public) return "Anyone with its public link can read this.";
  return change.openTo?.guests ? "Guests from outside the workspace can read this." : null;
}

/** The page its title leads to. A new one once it is made. */
export function proposalTarget({ change, state }: ChatProposalPart): { pageId: string; title: string } | null {
  if (change.kind === "add_rows" || change.kind === "update_rows") return { pageId: change.databaseId, title: change.title };
  if (change.kind !== "create_page") return { pageId: change.pageId, title: change.title };
  if (state === "applied") return { pageId: change.pageId, title: change.title };
  return change.parentId ? { pageId: change.parentId, title: change.parentTitle ?? "" } : null;
}

/** What to say when it did not go as asked. Null outcome: it was not answered. */
export function proposalTrouble(what: "apply" | "undo", outcome: ChatProposalOutcome | null): string | null {
  if (outcome === "done") return null;
  if (outcome === null) return what === "apply" ? "Couldn't apply it. Try again." : "Couldn't undo it. Try again.";
  if (outcome === "changed") return what === "apply" ? "This has changed since. Look again, then apply." : "Someone has changed this since, so it can't be undone here.";
  return what === "apply" ? "This can't be applied: what it changes is gone, or you can't change it." : "This can't be undone from here.";
}
