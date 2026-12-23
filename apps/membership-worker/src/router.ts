import type { Env } from "./env.js";
import { handleInternalJoin, handleInternalRemove, handleMembersStanding } from "./handlers/internal-members.js";
import { handleOrganizationSummary } from "./handlers/organization-summary.js";
import { handleHealth } from "./handlers/health.js";
import { handleCreateOrganization } from "./handlers/create-organization.js";
import { handleListOrganizations } from "./handlers/list-organizations.js";
import { handleGetOrganization } from "./handlers/get-organization.js";
import { handleUpdateOrganization } from "./handlers/update-organization.js";
import { handlePreviewInvitation } from "./handlers/preview-invitation.js";
import { handleListMembers } from "./handlers/list-members.js";
import { handleUpdateMemberRole } from "./handlers/update-member-role.js";
import { handleRemoveMember } from "./handlers/remove-member.js";
import { handleCreateInvitation } from "./handlers/create-invitation.js";
import { handleListInvitations } from "./handlers/list-invitations.js";
import { handleRevokeInvitation } from "./handlers/revoke-invitation.js";
import { handleAcceptInvitation } from "./handlers/accept-invitation.js";
import { handleAuthorizationContext } from "./handlers/authorization-context.js";
import { handleSyncAccountChildren } from "./handlers/sync-account-children.js";
import { handleResolveBillingParent } from "./handlers/resolve-billing-parent.js";
import { handleCreateServicePrincipalBinding, handleListServicePrincipalBindings, handleRevokeServicePrincipalBinding } from "./handlers/service-principal-bindings.js";
import { handleInternalSetProjectMember, handleListProjectMembers, handleRemoveProjectMember, handleSetProjectMember } from "./handlers/project-members.js";
import { handleCreateGroup, handleDeleteGroup, handleGetGroup, handleListGroups, handleLookupGroups, handleRemoveGroupMember, handleRemoveTeamspaceGroup, handleSetGroupMember, handleSetTeamspaceGroup, handleUpdateGroup } from "./handlers/groups.js";
import { handleScimGroups, isScimGroupsPath } from "./handlers/scim-groups.js";
import { errorResponse, notFound, methodNotAllowed } from "./http.js";
import { generateRequestId } from "./ids.js";

const REQUEST_ID_RE = /^[\w-]{1,128}$/;

export interface ActorContext {
  subjectId: string;
  subjectType: string;
}

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

function resolveActor(request: Request): ActorContext | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType };
}

const ORG_ID_RE = /^\/v1\/organizations\/([^/]+)$/;
const ORG_MEMBERS_RE = /^\/v1\/organizations\/([^/]+)\/members$/;
const ORG_MEMBER_ID_RE = /^\/v1\/organizations\/([^/]+)\/members\/([^/]+)$/;
const ORG_INVITATIONS_ACCEPT_RE = /^\/v1\/organizations\/([^/]+)\/invitations\/accept$/;
const ORG_INVITATIONS_RE = /^\/v1\/organizations\/([^/]+)\/invitations$/;
const ORG_INVITATION_ID_RE = /^\/v1\/organizations\/([^/]+)\/invitations\/([^/]+)$/;
// KT-1: a teamspace's people (a teamspace is a project).
const PROJECT_MEMBERS_RE = /^\/v1\/organizations\/([^/]+)\/projects\/([^/]+)\/members$/;
const PROJECT_MEMBER_ID_RE = /^\/v1\/organizations\/([^/]+)\/projects\/([^/]+)\/members\/([^/]+)$/;
// KT-4: groups, who is in them, and a group's role in a teamspace.
const GROUPS_RE = /^\/v1\/organizations\/([^/]+)\/groups$/;
const GROUP_ID_RE = /^\/v1\/organizations\/([^/]+)\/groups\/([^/]+)$/;
const GROUP_MEMBER_RE = /^\/v1\/organizations\/([^/]+)\/groups\/([^/]+)\/members\/([^/]+)$/;
const PROJECT_GROUP_RE = /^\/v1\/organizations\/([^/]+)\/projects\/([^/]+)\/groups\/([^/]+)$/;
const INTERNAL_GROUPS_LOOKUP_PATH = "/v1/internal/membership/groups/lookup";
const INTERNAL_PROJECT_MEMBERS_PATH = "/v1/internal/membership/project-members";
const INVITATION_PREVIEW_PATH = "/v1/invitations/preview";
const SP_BINDINGS_PATH = "/v1/internal/membership/service-principal-bindings";
const SP_BINDING_ID_RE = /^\/v1\/internal\/membership\/service-principal-bindings\/([^/]+)$/;

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    if (url.pathname === "/v1/internal/membership/authorization-context") {
      if (request.method === "POST") {
        return handleAuthorizationContext(request, env, requestId);
      }
      return methodNotAllowed(requestId);
    }

    // KS-7: a workspace's name and slug, for pages-worker (a guest's shared-with-me).
    const summary = url.pathname.match(/^\/v1\/internal\/membership\/organizations\/([^/]+)\/summary$/);
    if (summary) {
      if (request.method === "GET") return handleOrganizationSummary(request, env, requestId, summary[1]!);
      return methodNotAllowed(requestId);
    }

    // Internal child re-sync (MO3): billing-worker calls this after a billing
    // parent's plan changes to re-fan-out (upgrade) or freeze (downgrade) its
    // children. Service-binding only — not routed by api-edge.
    if (url.pathname === "/v1/internal/membership/account/children-sync") {
      if (request.method === "POST") {
        return handleSyncAccountChildren(request, env, requestId);
      }
      return methodNotAllowed(requestId);
    }

    // Internal billing-parent resolution (MO4): billing-worker resolves a child
    // org to the parent whose subscription covers it. Service-binding only.
    if (url.pathname === "/v1/internal/membership/organizations/billing-parent") {
      if (request.method === "POST") {
        return handleResolveBillingParent(request, env, requestId);
      }
      return methodNotAllowed(requestId);
    }

    // KT-1: pages-worker gives a new teamspace its owner and lets a person join an open one.
    if (url.pathname === INTERNAL_PROJECT_MEMBERS_PATH) {
      if (request.method === "PUT") return handleInternalSetProjectMember(request, env, requestId);
      return methodNotAllowed(requestId);
    }

    // KT-6: identity-worker lets in a person whose email is at a verified domain.
    if (url.pathname === "/v1/internal/membership/members") {
      if (request.method === "POST") return handleInternalJoin(request, env, requestId);
      return methodNotAllowed(requestId);
    }

    // KT-7: identity-worker asks who is a member, and takes out whom the directory did.
    if (url.pathname === "/v1/internal/membership/members/standing" || url.pathname === "/v1/internal/membership/members/remove") {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return url.pathname.endsWith("/standing") ? handleMembersStanding(request, env, requestId) : handleInternalRemove(request, env, requestId);
    }

    // KT-7: groups for an identity provider's SCIM client, from api-edge.
    if (isScimGroupsPath(url.pathname)) return handleScimGroups(request, env, requestId);

    // KT-4: pages-worker asks which groups a page can be shared with, or still is.
    if (url.pathname === INTERNAL_GROUPS_LOOKUP_PATH) {
      if (request.method === "POST") return handleLookupGroups(request, env, requestId);
      return methodNotAllowed(requestId);
    }

    // Internal service-principal binding routes
    const spBindingIdMatch = url.pathname.match(SP_BINDING_ID_RE);
    if (spBindingIdMatch) {
      if (request.method === "DELETE") {
        return handleRevokeServicePrincipalBinding(env, requestId, spBindingIdMatch[1]!, url);
      }
      return methodNotAllowed(requestId);
    }

    if (url.pathname === SP_BINDINGS_PATH) {
      if (request.method === "POST") {
        return handleCreateServicePrincipalBinding(request, env, requestId);
      }
      if (request.method === "GET") {
        return handleListServicePrincipalBindings(env, requestId, url);
      }
      return methodNotAllowed(requestId);
    }

    if (url.pathname === "/v1/organizations") {
      if (request.method === "POST") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handleCreateOrganization(request, env, requestId, actor);
      }
      if (request.method === "GET") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handleListOrganizations(env, requestId, actor, url);
      }
      return methodNotAllowed(requestId);
    }

    // What an invitation link may show its holder (KP-6). The caller is a
    // signed-in person: api-edge resolves the session and sends who they are.
    if (url.pathname === INVITATION_PREVIEW_PATH) {
      if (request.method === "POST") {
        const actor = resolveActor(request);
        const actorEmail = request.headers.get("x-actor-email");
        if (!actor || !actorEmail) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handlePreviewInvitation(request, env, requestId, { ...actor, email: actorEmail });
      }
      return methodNotAllowed(requestId);
    }

    const acceptMatch = url.pathname.match(ORG_INVITATIONS_ACCEPT_RE);
    if (acceptMatch) {
      if (request.method === "POST") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        const actorEmail = request.headers.get("x-actor-email");
        if (!actorEmail) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handleAcceptInvitation(request, env, requestId, { ...actor, email: actorEmail }, acceptMatch[1]!);
      }
      return methodNotAllowed(requestId);
    }

    const invitationIdMatch = url.pathname.match(ORG_INVITATION_ID_RE);
    if (invitationIdMatch) {
      if (request.method === "DELETE") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handleRevokeInvitation(env, requestId, actor, invitationIdMatch[1]!, invitationIdMatch[2]!);
      }
      return methodNotAllowed(requestId);
    }

    const invitationsMatch = url.pathname.match(ORG_INVITATIONS_RE);
    if (invitationsMatch) {
      if (request.method === "POST") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handleCreateInvitation(request, env, requestId, actor, invitationsMatch[1]!);
      }
      if (request.method === "GET") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handleListInvitations(env, requestId, actor, invitationsMatch[1]!, url);
      }
      return methodNotAllowed(requestId);
    }

    const orgMembersMatch = url.pathname.match(ORG_MEMBERS_RE);
    if (orgMembersMatch) {
      if (request.method === "GET") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        return handleListMembers(env, requestId, actor, orgMembersMatch[1]!, url);
      }
      return methodNotAllowed(requestId);
    }

    const memberIdMatch = url.pathname.match(ORG_MEMBER_ID_RE);
    if (memberIdMatch) {
      const actor = resolveActor(request);
      if (!actor) {
        return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      }
      if (request.method === "PATCH") {
        return handleUpdateMemberRole(request, env, requestId, actor, memberIdMatch[1]!, memberIdMatch[2]!);
      }
      if (request.method === "DELETE") {
        return handleRemoveMember(env, requestId, actor, memberIdMatch[1]!, memberIdMatch[2]!);
      }
      return methodNotAllowed(requestId);
    }

    const projectMembersMatch = url.pathname.match(PROJECT_MEMBERS_RE);
    const projectMemberMatch = url.pathname.match(PROJECT_MEMBER_ID_RE);
    if (projectMembersMatch || projectMemberMatch) {
      const actor = resolveActor(request);
      if (!actor) {
        return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      }
      if (projectMembersMatch) {
        if (request.method !== "GET") return methodNotAllowed(requestId);
        return await handleListProjectMembers(env, requestId, actor, projectMembersMatch[1]!, projectMembersMatch[2]!);
      }
      const [, org, project, subject] = projectMemberMatch!;
      if (request.method === "PUT") return await handleSetProjectMember(request, env, requestId, actor, org!, project!, subject!);
      if (request.method === "DELETE") return await handleRemoveProjectMember(env, requestId, actor, org!, project!, subject!);
      return methodNotAllowed(requestId);
    }

    const groups = url.pathname.match(GROUPS_RE);
    const group = url.pathname.match(GROUP_ID_RE);
    const groupMember = url.pathname.match(GROUP_MEMBER_RE);
    const projectGroup = url.pathname.match(PROJECT_GROUP_RE);
    if (groups || group || groupMember || projectGroup) {
      const actor = resolveActor(request);
      if (!actor) {
        return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      }
      const { method } = request;
      if (groups) {
        if (method === "GET") return await handleListGroups(env, requestId, actor, groups[1]!);
        if (method === "POST") return await handleCreateGroup(request, env, requestId, actor, groups[1]!);
      } else if (group) {
        const [, org, id] = group;
        if (method === "GET") return await handleGetGroup(env, requestId, actor, org!, id!);
        if (method === "PATCH") return await handleUpdateGroup(request, env, requestId, actor, org!, id!);
        if (method === "DELETE") return await handleDeleteGroup(env, requestId, actor, org!, id!);
      } else if (groupMember) {
        const [, org, id, user] = groupMember;
        if (method === "PUT") return await handleSetGroupMember(env, requestId, actor, org!, id!, user!);
        if (method === "DELETE") return await handleRemoveGroupMember(env, requestId, actor, org!, id!, user!);
      } else {
        const [, org, project, id] = projectGroup!;
        if (method === "PUT") return await handleSetTeamspaceGroup(request, env, requestId, actor, org!, project!, id!);
        if (method === "DELETE") return await handleRemoveTeamspaceGroup(env, requestId, actor, org!, project!, id!);
      }
      return methodNotAllowed(requestId);
    }

    const orgMatch = url.pathname.match(ORG_ID_RE);
    if (orgMatch) {
      if (request.method === "GET" || request.method === "PATCH") {
        const actor = resolveActor(request);
        if (!actor) {
          return errorResponse("unauthenticated", "Authentication required", 401, requestId);
        }
        if (request.method === "PATCH") {
          return handleUpdateOrganization(request, env, requestId, actor, orgMatch[1]!);
        }
        return handleGetOrganization(env, requestId, actor, orgMatch[1]!);
      }
      return methodNotAllowed(requestId);
    }

    return notFound(requestId, url.pathname);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
