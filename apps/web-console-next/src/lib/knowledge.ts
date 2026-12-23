/**
 * keeper-knowledge KE-1: what Home and Settings say about the member's
 * People, Companies and Tasks. Dependency-free.
 */

import { KNOWLEDGE_COLUMNS, KNOWLEDGE_ROLES, type KnowledgeResponse, type KnowledgeRole, type PublicKnowledgeRole } from "@saas/contracts/knowledge";

export const ROLE_LABELS: Record<KnowledgeRole, string> = { people: "People", companies: "Companies", tasks: "Tasks" };

/** Offered once: nobody has made any, the member may, and has not said no on this device. */
export function offersKnowledge(data: KnowledgeResponse | undefined, dismissed: boolean): boolean {
  return Boolean(data?.canSetUp) && !dismissed && KNOWLEDGE_ROLES.every((r) => data!.roles[r].state === "none");
}

/** What one row of Settings says under a role's name. */
export function roleLine(role: KnowledgeRole, now: PublicKnowledgeRole): string {
  if (now.state === "none") return "Not made yet";
  if (!now.databaseId) return "The database is gone, or you can't edit it any more";
  if (now.state === "off") return "Off";
  const names = KNOWLEDGE_COLUMNS[role].filter((c) => now.columns[c.key]).map((c) => c.name);
  return names.length > 0 ? `Uses ${names.join(", ")}` : "None of its columns are used";
}

/** The button that brings a role back, or makes it. */
export function startLabel(now: PublicKnowledgeRole): string {
  return now.databaseId ? "Turn on" : "Make it";
}
