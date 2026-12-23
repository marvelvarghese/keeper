// KR-20: a teamspace is a project (keeper-teams KT-2). Its people and settings
// are not kept here, but these routes answer about it as those do: a private
// one is there for its people and for whoever manages every teamspace, and it
// is archived as a teamspace, by pages-worker.

import type { MembershipFact } from "@saas/contracts/policy";
import type { ProjectsRepository } from "@saas/db/projects";
import type { Uuid } from "@saas/db/ids";
import { errorResponse } from "./http.js";
import { authorizeViaPolicy } from "./policy-client.js";
import type { ActorContext } from "./router.js";

/** No teamspace has it, so only a workspace-wide role manages it. */
const NO_TEAMSPACE = "00000000-0000-0000-0000-000000000000";

/** The private teamspaces shown to the caller: their own, or "all". */
export async function privateTeamspacesOf(
  policy: Fetcher,
  actor: ActorContext,
  orgId: Uuid,
  memberships: MembershipFact[],
  requestId: string,
): Promise<string[] | "all"> {
  // As in pages-worker, managing teamspaces is a person's act.
  if (actor.subjectType === "user") {
    const resource = { kind: "teamspace", orgId, id: NO_TEAMSPACE, projectId: NO_TEAMSPACE };
    const { allow } = await authorizeViaPolicy(policy, actor.subjectId, actor.subjectType, "teamspace.manage", resource, memberships, requestId);
    if (allow) return "all";
  }
  const own: string[] = [];
  for (const { kind, scope } of memberships) {
    if (kind === "role_assignment" && scope.kind === "project" && scope.orgId === orgId && scope.projectId) own.push(scope.projectId);
  }
  return own;
}

/** The answer when the project of an environment is not there for the caller (or could not be asked about); null when it is. */
export async function notThere(...asked: Parameters<typeof projectFor>): Promise<Response | null> {
  const requestId = asked[6];
  const shown = await projectFor(...asked);
  if (shown === "unavailable") return errorResponse("internal_error", "Service unavailable", 503, requestId);
  return shown === "hidden" ? errorResponse("not_found", "Not found", 404, requestId) : null;
}

/** What a project is for the caller; "hidden" when it is not there for them. */
export async function projectFor(
  repo: Pick<ProjectsRepository, "teamspaceAccess">,
  policy: Fetcher,
  actor: ActorContext,
  orgId: Uuid,
  projectId: Uuid,
  memberships: MembershipFact[],
  requestId: string,
): Promise<"project" | "teamspace" | "hidden" | "unavailable"> {
  const access = await repo.teamspaceAccess(orgId, projectId);
  if (!access.ok) return "unavailable";
  if (access.value === null) return "project";
  if (access.value !== "private") return "teamspace";
  const own = await privateTeamspacesOf(policy, actor, orgId, memberships, requestId);
  return own === "all" || own.includes(projectId) ? "teamspace" : "hidden";
}
