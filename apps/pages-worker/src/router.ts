import { PAGE_ATTRIBUTED_INTERNAL_CALLERS } from "@saas/contracts/pages";
import { AccessUnavailableError } from "./access.js";
import type { Uuid } from "@saas/db/ids";
import { createSqlExecutor } from "@saas/db/d1";
import { createPagesRepository } from "@saas/db/pages";
import { isMethodAllowedForAgent } from "./agent-scope.js";
import type { ActorContext } from "./authz.js";
import type { Env } from "./env.js";
import {
  handleCreateAgentConnection,
  handleListAgentConnections,
  handleResolveAgentToken,
  handleRevokeAgentConnection,
  INTERNAL_CALLER_HEADER,
  INTERNAL_HOST,
  isInternalMcpRequest,
} from "./handlers/agent-connections.js";
import {
  handleDeleteFavorite,
  handleListFavorites,
  handleListRecents,
  handleListTrash,
  handlePutFavorite,
} from "./handlers/collections.js";
import {
  handleAppendBlocks,
  handleAppendContent,
  handleDeleteBlock,
  handleGetContent,
  handleGetDoc,
  handleListBlocks,
  handleMergeDoc,
  handleSeedDoc,
  handleUpdateBlock,
} from "./handlers/doc.js";
import { handleRowChanges } from "./handlers/row-changes.js";
import { handleGetVersion, handleListVersions, handleRestoreVersion } from "./handlers/versions.js";
import { handleCreateComment, handleDeleteComment, handleListComments, handleUpdateComment } from "./handlers/comments.js";
import { handleInbox } from "./handlers/inbox.js";
import { handleReadableDatabases, handleReadablePages } from "./handlers/readable.js";
import { handleBacklinks, handleSearch } from "./handlers/search.js";
import { handleMyTasks } from "./handlers/my-tasks.js";
import { handleResolveEmbed } from "./handlers/embeds.js";
import { handleListReminders } from "./handlers/reminders.js";
import { handleCreateSyncedBlock, handleGetSyncedBlock, handleGetSyncedDoc, handleMergeSyncedDoc } from "./handlers/synced.js";
import { handleCheckFormula } from "./handlers/computed.js";
import { handleDeleteFormLink, handleInternalForm, handleMemberSubmission, handlePutFormLink, INTERNAL_FORM_RE, isFromEdge } from "./handlers/forms.js";
import { handleAggregateDatabase } from "./handlers/aggregate.js";
import { handleChangeRelations, handleGetRelations, handleReplaceRelations } from "./handlers/relations.js";
import {
  handleDeleteGrant,
  handleDeleteRestriction,
  handleGetPageAccess,
  handleListGuests,
  handleListRestrictedPages,
  handleListShared,
  handlePutGrant,
  handlePutRestriction,
  handleReclaim,
  handleRemoveGuest,
  handleSharedWithMe,
} from "./handlers/sharing.js";
import { handleDeletePublicLink, handleGetPublicLink, handlePublicPage, handlePutPublicLink } from "./handlers/public-pages.js";
import {
  handleCreateProperty,
  handleCreateRow,
  handleCreateView,
  handleDeleteProperty,
  handleDeleteView,
  handleGetDatabase,
  handleListProperties,
  handleListViews,
  handleQueryDatabase,
  handleUpdateProperty,
  handleUpdateValues,
  handleUpdateView,
} from "./handlers/databases.js";
import {
  handleCreateAutomation,
  handleDeleteAutomation,
  handleListAutomationRuns,
  handleListAutomations,
  handleRetryAutomationRun,
  handleUpdateAutomation,
} from "./handlers/automations.js";
import {
  handleCreateSlackDestination,
  handleDeleteSlackDestination,
  handleListSlackDestinations,
  handleTestSlackDestination,
  handleUpdateSlackDestination,
} from "./handlers/slack.js";
import { handleGetNotePosts, handlePutNotePosts, handleWakeNotePosts } from "./handlers/note-posts.js";

/** KC-9: a member's own inbox. */
const INBOX_RE = /^\/v1\/organizations\/([^/]+)\/inbox(?:\/([^/]+))?$/;
/** KD-11: the caller's open tasks, from every database. */
const MY_TASKS_RE = /^\/v1\/organizations\/([^/]+)\/my-tasks$/;
import { INTERNAL_FILES_DELETE_PATH } from "@saas/contracts/pages";
import { handleDeleteFiles, handleGetFile, handleGetFileContent, handleUploadFile } from "./handlers/files.js";
import { handleExportPage } from "./handlers/export.js";
import { handleGetWorkspaceSettings, handleUnpublishAll, handleUpdateWorkspaceSettings } from "./handlers/workspace-settings.js";
import { handleCancelImport, handleCreateImport, handleGetImport, handleListImports } from "./handlers/imports.js";
import {
  handleArchiveTeamspace,
  handleCreateTeamspace,
  handleJoinTeamspace,
  handleListTeamspaces,
  handleRecheckTeamspaces,
  handleUnarchiveTeamspace,
  handleUpdateTeamspace,
  INTERNAL_TEAMSPACES_RECHECK_PATH,
} from "./handlers/teamspaces.js";
import { GITHUB_PULL_REQUESTS_CHANGED_PATH, handlePullRequestsChanged } from "./github/links.js";
import { handleFindKnown } from "./handlers/find-known.js";
import { handleAboutMe, handleAboutMeText, handleBriefSources, handleFillKnowledge, handleFillTasks, handleGetKnowledge, handleSetUpKnowledge, handleStopKnowledge, handleTodos, handleUseDatabase, knowledgeRole } from "./handlers/knowledge.js";
import { handleListLinked, handleRemoveLink } from "./handlers/linked.js";
import { handleMergePreview, handleMergeRows } from "./handlers/merge.js";
import { handleSharePreview, handleShareRow } from "./handlers/share.js";
import { handleHealth } from "./handlers/health.js";
import { handleListTemplates, handleMarkTemplate, handleUnmarkTemplate, handleUseTemplate } from "./handlers/templates.js";
import { handleLinkPreview } from "./handlers/link-previews.js";
import {
  handleCreatePage,
  handleDeletePage,
  handleGetPage,
  handleListPages,
  handleRestorePage,
  handleUpdatePage,
} from "./handlers/pages.js";
import { pageNotFound, type RouteContext } from "./handlers/shared.js";
import { errorResponse, methodNotAllowed, notFound } from "./http.js";
import {
  agentConnectionPublicId,
  generateRequestId,
  parseAgentConnectionPublicId,
  parseFilePublicId,
  parseSyncedPublicId,
  parseImportJobPublicId,
  parseOrgPublicId,
  parsePagePublicId,
  parseTeamspacePublicId,
} from "./ids.js";

// The internal paths ARE the public ones: api-edge authenticates the caller,
// sets the actor headers and forwards `/v1/organizations/{org}/…` unchanged,
// exactly as it does for projects-worker. This worker is not publicly
// routable, so it trusts those headers.

const REQUEST_ID_RE = /^[\w-]{1,128}$/;

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

/**
 * Internal workers whose writes are attributed on the page's versions (KG-4).
 * mcp-worker also sends `x-internal-caller`, but its writes are attributed to
 * the agent connection they carry, so it is not listed here.
 */
export const ATTRIBUTED_INTERNAL_CALLERS: ReadonlySet<string> = new Set(PAGE_ATTRIBUTED_INTERNAL_CALLERS);

function resolveActor(request: Request): ActorContext | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  const actor: ActorContext = { subjectId, subjectType };
  // KS-4: a guest grant matches the session's email.
  const email = request.headers.get("x-actor-email");
  if (email) actor.email = email.trim().toLowerCase();
  // Attribution, never authority: the actor's access is checked exactly as
  // for any other request. An agent connection's attribution wins over it.
  const caller = request.headers.get(INTERNAL_CALLER_HEADER);
  if (
    caller !== null &&
    ATTRIBUTED_INTERNAL_CALLERS.has(caller) &&
    request.headers.get("x-agent-connection-id") === null &&
    new URL(request.url).hostname === INTERNAL_HOST
  ) {
    actor.via = caller;
  }
  return actor;
}

/**
 * When `x-agent-connection-id` is set, loads the connection from D1, enforces
 * that it is active, belongs to `orgId`, and belongs to `actor.subjectId`,
 * refuses agent-connection management and read-only non-GET calls with 404,
 * and touches `last_used_at` (throttled to at most once a minute in SQL).
 */
async function attachAgentContext(
  request: Request,
  env: Env,
  orgId: Uuid,
  actor: ActorContext,
  resource: string,
  requestId: string,
): Promise<ActorContext | Response> {
  const rawConnId = request.headers.get("x-agent-connection-id");
  if (rawConnId === null) return actor;

  // Agents may never manage agent connections.
  if (resource === "agent-connections") {
    return errorResponse("not_found", "Not found", 404, requestId);
  }

  const connUuid = parseAgentConnectionPublicId(rawConnId);
  if (!connUuid) return errorResponse("not_found", "Not found", 404, requestId);

  if (!env.PLATFORM_DB) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createPagesRepository(executor);
    const found = await repo.getAgentConnectionById(connUuid);
    if (!found.ok) {
      return found.error.kind === "not_found"
        ? errorResponse("not_found", "Not found", 404, requestId)
        : errorResponse("internal_error", "Service unavailable", 503, requestId);
    }

    const conn = found.value;
    if (conn.revokedAt !== null || conn.orgId !== orgId || conn.userId !== actor.subjectId) {
      return errorResponse("not_found", "Not found", 404, requestId);
    }

    const withAgent: ActorContext = {
      ...actor,
      agent: {
        connectionId: agentConnectionPublicId(conn.id),
        connectionUuid: conn.id as Uuid,
        access: conn.access,
        rootPageId: conn.rootPageId as Uuid | null,
        name: conn.name,
      },
    };

    if (!isMethodAllowedForAgent(withAgent, request.method, new URL(request.url).pathname)) {
      return errorResponse("not_found", "Not found", 404, requestId);
    }

    await repo.touchAgentConnectionLastUsed(conn.id as Uuid, new Date());
    return withAgent;
  } catch {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  } finally {
    await executor.dispose();
  }
}

// Public signed file content route (no actor headers; HMAC signature is the auth).
const FILE_CONTENT_RE = /^\/v1\/files\/([^/]+)\/content$/;

// Internal route for mcp-worker token resolution over a service binding.
const INTERNAL_AGENT_RESOLVE_PATH = "/v1/internal/pages/agent-connections/resolve";

// Everything under one organization: the first capture is the org, the second
// the rest of the path.
const ORG_SCOPED_RE = /^\/v1\/organizations\/([^/]+)\/(pages|files|link-previews|trash|favorites|recents|agent-connections|databases|search|shared|guests|restricted-pages|imports|formulas|templates|synced-blocks|embeds|reminders|teamspaces|readable-pages|workspace-settings|slack-destinations|note-posts|knowledge|readable-databases|row-changes)(?:\/(.*))?$/;

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type PageHandler = (ctx: RouteContext, pageId: Uuid) => Promise<Response>;
type PageBlockHandler = (ctx: RouteContext, pageId: Uuid, blockId: string) => Promise<Response>;
type FileHandler = (ctx: RouteContext, fileId: Uuid) => Promise<Response>;
type AgentConnectionHandler = (ctx: RouteContext, connectionId: Uuid) => Promise<Response>;
type CollectionHandler = (ctx: RouteContext) => Promise<Response>;
type SyncedHandler = (ctx: RouteContext, syncedId: Uuid) => Promise<Response>;
type ImportHandler = (ctx: RouteContext, jobId: Uuid) => Promise<Response>;
type TeamspaceHandler = (ctx: RouteContext, projectId: Uuid) => Promise<Response>;

const PAGES: Partial<Record<Method, CollectionHandler>> = {
  POST: handleCreatePage,
  GET: handleListPages,
};
const PAGE: Partial<Record<Method, PageHandler>> = {
  GET: handleGetPage,
  PATCH: handleUpdatePage,
  DELETE: handleDeletePage,
};
const PAGE_RESTORE: Partial<Record<Method, PageHandler>> = { POST: handleRestorePage };
const PAGE_DOC: Partial<Record<Method, PageHandler>> = { GET: handleGetDoc, POST: handleMergeDoc };
const PAGE_CONTENT: Partial<Record<Method, PageHandler>> = { GET: handleGetContent, POST: handleAppendContent };
const PAGE_BLOCKS: Partial<Record<Method, PageHandler>> = {
  GET: handleListBlocks,
  POST: handleAppendBlocks,
};
const PAGE_BLOCK: Partial<Record<Method, PageBlockHandler>> = {
  PATCH: handleUpdateBlock,
  DELETE: handleDeleteBlock,
};
const PAGE_SEED: Partial<Record<Method, PageHandler>> = { POST: handleSeedDoc };
// KS-7: who has access and why (and, since KC-2, read/write for the room).
const PAGE_ACCESS: Partial<Record<Method, PageHandler>> = { GET: handleGetPageAccess };
const PAGE_GRANTS: Partial<Record<Method, PageHandler>> = { PUT: handlePutGrant };
const PAGE_GRANT: Partial<Record<Method, PageBlockHandler>> = { DELETE: handleDeleteGrant };
const PAGE_RESTRICTION: Partial<Record<Method, PageHandler>> = { PUT: handlePutRestriction, DELETE: handleDeleteRestriction };
const PAGE_RECLAIM: Partial<Record<Method, PageHandler>> = { POST: handleReclaim };
// KS-9: publish to the web.
const PAGE_PUBLIC_LINK: Partial<Record<Method, PageHandler>> = { GET: handleGetPublicLink, PUT: handlePutPublicLink, DELETE: handleDeletePublicLink };
const SHARED: Partial<Record<Method, CollectionHandler>> = { GET: handleListShared };
const GUESTS: Partial<Record<Method, CollectionHandler>> = { GET: handleListGuests };
// KT-5: what the workspace lets its people do; owners and admins.
const WORKSPACE_SETTINGS: Partial<Record<Method, CollectionHandler>> = { GET: handleGetWorkspaceSettings, PATCH: handleUpdateWorkspaceSettings };
const UNPUBLISH_ALL: Partial<Record<Method, CollectionHandler>> = { POST: handleUnpublishAll };
const RESTRICTED_PAGES: Partial<Record<Method, CollectionHandler>> = { GET: handleListRestrictedPages };
// KR-6: a page, or its subtree, as Markdown or HTML.
const PAGE_EXPORT: Partial<Record<Method, PageHandler>> = { GET: handleExportPage };
// KD-2: databases; the block id slot carries a property's or view's public id.
const DATABASE: Partial<Record<Method, PageHandler>> = { GET: handleGetDatabase };
const DATABASE_PROPERTIES: Partial<Record<Method, PageHandler>> = { GET: handleListProperties, POST: handleCreateProperty };
const DATABASE_PROPERTY: Partial<Record<Method, PageBlockHandler>> = { PATCH: handleUpdateProperty, DELETE: handleDeleteProperty };
const DATABASE_VIEWS: Partial<Record<Method, PageHandler>> = { GET: handleListViews, POST: handleCreateView };
const DATABASE_VIEW: Partial<Record<Method, PageBlockHandler>> = { PATCH: handleUpdateView, DELETE: handleDeleteView };
// KA-7: forms; the block id slot carries the form view's public id.
const FORM_LINK: Partial<Record<Method, PageBlockHandler>> = { PUT: handlePutFormLink, DELETE: handleDeleteFormLink };
const FORM_SUBMISSIONS: Partial<Record<Method, PageBlockHandler>> = { POST: handleMemberSubmission };
// KU-4: automations; the block id slot carries the automation's id.
const DATABASE_AUTOMATIONS: Partial<Record<Method, PageHandler>> = { GET: handleListAutomations, POST: handleCreateAutomation };
const DATABASE_AUTOMATION: Partial<Record<Method, PageBlockHandler>> = { PATCH: handleUpdateAutomation, DELETE: handleDeleteAutomation };
const AUTOMATION_RUNS: Partial<Record<Method, PageBlockHandler>> = { GET: handleListAutomationRuns };
const DATABASE_ROWS: Partial<Record<Method, PageHandler>> = { POST: handleCreateRow };
const DATABASE_QUERY: Partial<Record<Method, PageHandler>> = { POST: handleQueryDatabase };
// KA-4: grouped counts and sums, for agents and charts.
const DATABASE_AGGREGATE: Partial<Record<Method, PageHandler>> = { POST: handleAggregateDatabase };
const PAGE_VALUES: Partial<Record<Method, PageHandler>> = { PATCH: handleUpdateValues };
// KA-2: a row's links for one relation property; the block id slot carries the property's public id.
const PAGE_RELATIONS: Partial<Record<Method, PageBlockHandler>> = { GET: handleGetRelations, PUT: handleReplaceRelations, POST: handleChangeRelations };
const PAGE_VERSIONS: Partial<Record<Method, PageHandler>> = { GET: handleListVersions };
// KC-6: comments; the block id slot carries the comment's public id.
const PAGE_COMMENTS: Partial<Record<Method, PageHandler>> = { GET: handleListComments, POST: handleCreateComment };
const PAGE_COMMENT: Partial<Record<Method, PageBlockHandler>> = { PATCH: handleUpdateComment, DELETE: handleDeleteComment };
// KC-4: a version, and its restore; the block id slot carries the version's public id.
const PAGE_VERSION: Partial<Record<Method, PageBlockHandler>> = { GET: handleGetVersion };
const PAGE_VERSION_RESTORE: Partial<Record<Method, PageBlockHandler>> = { POST: handleRestoreVersion };
const PAGE_FILES: Partial<Record<Method, PageHandler>> = { POST: handleUploadFile };
const FILE: Partial<Record<Method, FileHandler>> = { GET: handleGetFile };
const LINK_PREVIEWS: Partial<Record<Method, CollectionHandler>> = { POST: handleLinkPreview };
const TRASH: Partial<Record<Method, CollectionHandler>> = { GET: handleListTrash };
const FAVORITES: Partial<Record<Method, CollectionHandler>> = { GET: handleListFavorites };
const FAVORITE: Partial<Record<Method, PageHandler>> = {
  PUT: handlePutFavorite,
  DELETE: handleDeleteFavorite,
};
const RECENTS: Partial<Record<Method, CollectionHandler>> = { GET: handleListRecents };
// KS-2: full-text search, and the pages that link to a page.
// KG-17: for meetings-worker; not at the edge.
const READABLE_PAGES: Partial<Record<Method, CollectionHandler>> = { POST: handleReadablePages };
// KH-2: for the chat in meetings-worker; not at the edge.
// KH-4: between Workers only.
const ROW_CHANGES: Partial<Record<Method, CollectionHandler>> = { POST: handleRowChanges };
const READABLE_DATABASES: Partial<Record<Method, CollectionHandler>> = { POST: handleReadableDatabases };
const SEARCH: Partial<Record<Method, CollectionHandler>> = { GET: handleSearch };
// KA-3: a formula checked against a database without saving it.
const FORMULA_CHECK: Partial<Record<Method, CollectionHandler>> = { POST: handleCheckFormula };
// KE-3: a person's or company's meetings and mentions; the block id slot carries the linked page's public id.
const PAGE_LINKED: Partial<Record<Method, PageHandler>> = { GET: handleListLinked };
const PAGE_LINK: Partial<Record<Method, PageBlockHandler>> = { DELETE: handleRemoveLink };
// KE-7: a person or company copied to a teamspace, and two rows made one.
const PAGE_SHARE: Partial<Record<Method, PageHandler>> = { GET: handleSharePreview, POST: handleShareRow };
const PAGE_MERGE: Partial<Record<Method, PageBlockHandler>> = { GET: handleMergePreview, POST: handleMergeRows };
const PAGE_BACKLINKS: Partial<Record<Method, PageHandler>> = { GET: handleBacklinks };
// KB-7: the caller's reminders.
const REMINDERS: Partial<Record<Method, CollectionHandler>> = { GET: handleListReminders };
// KB-5: what a link embeds as.
const EMBEDS_RESOLVE: Partial<Record<Method, CollectionHandler>> = { GET: handleResolveEmbed };
// KB-4: synced blocks.
const SYNCED_BLOCKS: Partial<Record<Method, CollectionHandler>> = { POST: handleCreateSyncedBlock };
const SYNCED_BLOCK: Partial<Record<Method, SyncedHandler>> = { GET: handleGetSyncedBlock };
const SYNCED_DOC: Partial<Record<Method, SyncedHandler>> = { GET: handleGetSyncedDoc, POST: handleMergeSyncedDoc };
// KU-6: Slack channels.
const SLACK_DESTINATIONS: Partial<Record<Method, CollectionHandler>> = { GET: handleListSlackDestinations, POST: handleCreateSlackDestination };
// KR-4: import jobs.
const IMPORTS: Partial<Record<Method, CollectionHandler>> = { GET: handleListImports, POST: handleCreateImport };
const IMPORT: Partial<Record<Method, ImportHandler>> = { GET: handleGetImport };
const IMPORT_CANCEL: Partial<Record<Method, ImportHandler>> = { POST: handleCancelImport };
// KR-7: templates. Marking needs edit on the page; a use, read on the template.
const PAGE_TEMPLATE: Partial<Record<Method, PageHandler>> = { PUT: handleMarkTemplate, DELETE: handleUnmarkTemplate };
const TEMPLATES: Partial<Record<Method, CollectionHandler>> = { GET: handleListTemplates };
const TEMPLATE_USE: Partial<Record<Method, PageHandler>> = { POST: handleUseTemplate };
// KT-2: which of these pages the caller may read, for meetings-worker (the edge has no such route).
// KE-1: the member's People, Companies and Tasks.
const KNOWLEDGE: Partial<Record<Method, CollectionHandler>> = { GET: handleGetKnowledge, POST: handleSetUpKnowledge };
// KT-2: teamspaces.
const TEAMSPACES: Partial<Record<Method, CollectionHandler>> = { GET: handleListTeamspaces, POST: handleCreateTeamspace };
const TEAMSPACE: Partial<Record<Method, TeamspaceHandler>> = { PATCH: handleUpdateTeamspace };
const TEAMSPACE_ACTIONS: Readonly<Record<string, Partial<Record<Method, TeamspaceHandler>>>> = {
  archive: { POST: handleArchiveTeamspace },
  unarchive: { POST: handleUnarchiveTeamspace },
  join: { POST: handleJoinTeamspace },
};
const AGENT_CONNECTIONS: Partial<Record<Method, CollectionHandler>> = {
  GET: handleListAgentConnections,
  POST: handleCreateAgentConnection,
};
const AGENT_CONNECTION: Partial<Record<Method, AgentConnectionHandler>> = {
  DELETE: handleRevokeAgentConnection,
};

interface Matched {
  collection?: Partial<Record<Method, CollectionHandler>>;
  page?: { handlers: Partial<Record<Method, PageHandler>>; publicId: string };
  pageBlock?: { handlers: Partial<Record<Method, PageBlockHandler>>; publicId: string; blockId: string };
  file?: { handlers: Partial<Record<Method, FileHandler>>; publicId: string };
  agentConnection?: { handlers: Partial<Record<Method, AgentConnectionHandler>>; publicId: string };
  synced?: { handlers: Partial<Record<Method, SyncedHandler>>; publicId: string };
  teamspace?: { handlers: Partial<Record<Method, TeamspaceHandler>>; publicId: string };
  importJob?: { handlers: Partial<Record<Method, ImportHandler>>; publicId: string };
}

function match(resource: string, rest: string | undefined): Matched | null {
  const segments = rest ? rest.split("/") : [];
  if (segments.some((segment) => segment.length === 0)) return null;
  const [first, second, third, ...more] = segments;

  if (resource === "pages") {
    if (first === undefined) return { collection: PAGES };
    if (second === undefined) return { page: { handlers: PAGE, publicId: first } };
    if (third !== undefined) {
      if (second === "comments") {
        if (more.length > 0) return null;
        return { pageBlock: { handlers: PAGE_COMMENT, publicId: first, blockId: third } };
      }
      if (second === "grants" && more.length === 0) return { pageBlock: { handlers: PAGE_GRANT, publicId: first, blockId: third } };
      if (second === "access" && third === "reclaim" && more.length === 0) return { page: { handlers: PAGE_RECLAIM, publicId: first } };
      if (second === "versions") {
        if (more.length === 0) return { pageBlock: { handlers: PAGE_VERSION, publicId: first, blockId: third } };
        if (more.length === 1 && more[0] === "restore") {
          return { pageBlock: { handlers: PAGE_VERSION_RESTORE, publicId: first, blockId: third } };
        }
        return null;
      }
      if (more.length > 0) return null;
      if (second === "merge") return { pageBlock: { handlers: PAGE_MERGE, publicId: first, blockId: third } };
      if (second === "linked") return { pageBlock: { handlers: PAGE_LINK, publicId: first, blockId: third } };
      if (second === "relations") return { pageBlock: { handlers: PAGE_RELATIONS, publicId: first, blockId: third } };
      if (second === "blocks") {
        let blockId: string;
        try {
          blockId = decodeURIComponent(third);
        } catch {
          return null;
        }
        return { pageBlock: { handlers: PAGE_BLOCK, publicId: first, blockId } };
      }
      return null;
    }
    if (second === "restore") return { page: { handlers: PAGE_RESTORE, publicId: first } };
    if (second === "doc") return { page: { handlers: PAGE_DOC, publicId: first } };
    if (second === "content") return { page: { handlers: PAGE_CONTENT, publicId: first } };
    if (second === "blocks") return { page: { handlers: PAGE_BLOCKS, publicId: first } };
    if (second === "seed") return { page: { handlers: PAGE_SEED, publicId: first } };
    if (second === "access") return { page: { handlers: PAGE_ACCESS, publicId: first } };
    if (second === "grants") return { page: { handlers: PAGE_GRANTS, publicId: first } };
    if (second === "restriction") return { page: { handlers: PAGE_RESTRICTION, publicId: first } };
    if (second === "export") return { page: { handlers: PAGE_EXPORT, publicId: first } };
    if (second === "public-link") return { page: { handlers: PAGE_PUBLIC_LINK, publicId: first } };
    if (second === "versions") return { page: { handlers: PAGE_VERSIONS, publicId: first } };
    if (second === "comments") return { page: { handlers: PAGE_COMMENTS, publicId: first } };
    if (second === "values") return { page: { handlers: PAGE_VALUES, publicId: first } };
    if (second === "files") return { page: { handlers: PAGE_FILES, publicId: first } };
    if (second === "share") return { page: { handlers: PAGE_SHARE, publicId: first } };
    if (second === "linked") return { page: { handlers: PAGE_LINKED, publicId: first } };
    if (second === "backlinks") return { page: { handlers: PAGE_BACKLINKS, publicId: first } };
    if (second === "template") return { page: { handlers: PAGE_TEMPLATE, publicId: first } };
    return null;
  }
  if (resource === "databases" && more.length === 0) {
    if (first === undefined) return null;
    if (second === undefined) return { page: { handlers: DATABASE, publicId: first } };
    if (third === undefined) {
      if (second === "properties") return { page: { handlers: DATABASE_PROPERTIES, publicId: first } };
      if (second === "views") return { page: { handlers: DATABASE_VIEWS, publicId: first } };
      if (second === "automations") return { page: { handlers: DATABASE_AUTOMATIONS, publicId: first } };
      if (second === "rows") return { page: { handlers: DATABASE_ROWS, publicId: first } };
      if (second === "query") return { page: { handlers: DATABASE_QUERY, publicId: first } };
      if (second === "aggregate") return { page: { handlers: DATABASE_AGGREGATE, publicId: first } };
      return null;
    }
    if (second === "properties") return { pageBlock: { handlers: DATABASE_PROPERTY, publicId: first, blockId: third } };
    if (second === "automations") return { pageBlock: { handlers: DATABASE_AUTOMATION, publicId: first, blockId: third } };
    if (second === "views") return { pageBlock: { handlers: DATABASE_VIEW, publicId: first, blockId: third } };
    return null;
  }
  if (resource === "databases" && first !== undefined && second === "views" && third !== undefined && more.length === 1) {
    // KA-7: a form view's public link, and a member's answers.
    if (more[0] === "form-link") return { pageBlock: { handlers: FORM_LINK, publicId: first, blockId: third } };
    if (more[0] === "submissions") return { pageBlock: { handlers: FORM_SUBMISSIONS, publicId: first, blockId: third } };
    return null;
  }
  if (resource === "databases" && first !== undefined && second === "automations" && third !== undefined && more[0] === "runs") {
    if (more.length === 1) return { pageBlock: { handlers: AUTOMATION_RUNS, publicId: first, blockId: third } };
    const run = more[1]!;
    if (more.length === 3 && more[2] === "retry") {
      const AUTOMATION_RUN_RETRY: Partial<Record<Method, PageBlockHandler>> = { POST: (ctx, databaseId, id) => handleRetryAutomationRun(ctx, databaseId, id, run) };
      return { pageBlock: { handlers: AUTOMATION_RUN_RETRY, publicId: first, blockId: third } };
    }
    return null;
  }
  if (resource === "files") {
    if (first === undefined || second !== undefined) return null;
    return { file: { handlers: FILE, publicId: first } };
  }
  if (resource === "favorites") {
    if (first === undefined) return { collection: FAVORITES };
    if (second === undefined) return { page: { handlers: FAVORITE, publicId: first } };
    return null;
  }
  if (resource === "synced-blocks") {
    if (first === undefined) return { collection: SYNCED_BLOCKS };
    if (second === undefined) return { synced: { handlers: SYNCED_BLOCK, publicId: first } };
    if (second === "doc" && third === undefined) return { synced: { handlers: SYNCED_DOC, publicId: first } };
    return null;
  }
  if (resource === "slack-destinations") {
    if (first === undefined) return { collection: SLACK_DESTINATIONS };
    if (third !== undefined) return null;
    const id = first;
    if (second === "test") return { collection: { POST: (ctx: RouteContext) => handleTestSlackDestination(ctx, id) } };
    if (second !== undefined) return null;
    return {
      collection: {
        PATCH: (ctx: RouteContext) => handleUpdateSlackDestination(ctx, id),
        DELETE: (ctx: RouteContext) => handleDeleteSlackDestination(ctx, id),
      },
    };
  }
  // KX-6: which channel meeting notes are posted to.
  if (resource === "note-posts") {
    if (first === undefined) return { collection: { GET: handleGetNotePosts, PUT: handlePutNotePosts } };
    return first === "wake" && second === undefined ? { collection: { POST: handleWakeNotePosts } } : null;
  }
  if (resource === "guests") {
    if (first === undefined) return { collection: GUESTS };
    if (second !== undefined) return null;
    const email = first;
    return { collection: { DELETE: (ctx: RouteContext) => handleRemoveGuest(ctx, email) } };
  }
  if (resource === "imports") {
    if (first === undefined) return { collection: IMPORTS };
    if (third !== undefined) return null;
    if (second === undefined) return { importJob: { handlers: IMPORT, publicId: first } };
    if (second === "cancel") return { importJob: { handlers: IMPORT_CANCEL, publicId: first } };
    return null;
  }
  if (resource === "workspace-settings") {
    if (first === undefined) return { collection: WORKSPACE_SETTINGS };
    return first === "unpublish-all" && second === undefined ? { collection: UNPUBLISH_ALL } : null;
  }
  if (resource === "knowledge") {
    if (first === undefined) return { collection: KNOWLEDGE };
    if (first === "fill" && second === undefined) return { collection: { POST: handleFillKnowledge } };
    if (first === "about" && second === undefined) return { collection: { PUT: handleAboutMe } };
    if (first === "about-text" && second === undefined) return { collection: { POST: handleAboutMeText } };
    if (first === "todos" && second === undefined) return { collection: { POST: handleTodos } };
    if (first === "find" && second === undefined) return { collection: { GET: handleFindKnown } };
    if (first === "brief" && second === undefined) return { collection: { POST: handleBriefSources } };
    const role = second === undefined ? knowledgeRole(first) : null;
    // KE-4: a POST to `tasks` is meetings-worker's, with a meeting's action items.
    const items = role === "tasks" ? { POST: handleFillTasks } : {};
    return role ? { collection: { ...items, PUT: (ctx: RouteContext) => handleUseDatabase(ctx, role), DELETE: (ctx: RouteContext) => handleStopKnowledge(ctx, role) } } : null;
  }
  if (resource === "teamspaces") {
    if (first === undefined) return { collection: TEAMSPACES };
    if (third !== undefined) return null;
    const handlers = second === undefined ? TEAMSPACE : Object.hasOwn(TEAMSPACE_ACTIONS, second) ? TEAMSPACE_ACTIONS[second] : undefined;
    return handlers ? { teamspace: { handlers, publicId: first } } : null;
  }
  if (resource === "templates") {
    if (first === undefined) return { collection: TEMPLATES };
    if (second === "use" && third === undefined) return { page: { handlers: TEMPLATE_USE, publicId: first } };
    return null;
  }
  if (resource === "agent-connections") {
    if (first === undefined) return { collection: AGENT_CONNECTIONS };
    if (second === undefined) return { agentConnection: { handlers: AGENT_CONNECTION, publicId: first } };
    return null;
  }
  // KB-5: …/embeds/resolve.
  if (resource === "embeds") return first === "resolve" && second === undefined ? { collection: EMBEDS_RESOLVE } : null;
  if (resource === "formulas") return first === "check" && second === undefined ? { collection: FORMULA_CHECK } : null;
  if (first !== undefined) return null;
  if (resource === "link-previews") return { collection: LINK_PREVIEWS };
  if (resource === "trash") return { collection: TRASH };
  if (resource === "recents") return { collection: RECENTS };
  if (resource === "reminders") return { collection: REMINDERS };
  if (resource === "readable-pages") return { collection: READABLE_PAGES };
  if (resource === "readable-databases") return { collection: READABLE_DATABASES };
  if (resource === "row-changes") return { collection: ROW_CHANGES };
  if (resource === "search") return { collection: SEARCH };
  if (resource === "shared") return { collection: SHARED };
  if (resource === "restricted-pages") return { collection: RESTRICTED_PAGES };
  return null;
}

const PUBLIC_PAGE_PREFIX = "/v1/public/pages/";

export async function route(request: Request, env: Env, execution?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    const contentMatch = url.pathname.match(FILE_CONTENT_RE);
    if (contentMatch) {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return await handleGetFileContent(request, env, requestId, contentMatch[1]!);
    }

    // KA-7: the public form, through api-edge only; any other caller finds nothing.
    const formMatch = url.pathname.match(INTERNAL_FORM_RE);
    if (formMatch) {
      if (!isFromEdge(request)) return notFound(requestId, url.pathname);
      return await handleInternalForm(request, env, requestId, formMatch[1]!, formMatch[2] !== undefined);
    }

    if (url.pathname === INTERNAL_AGENT_RESOLVE_PATH) {
      if (!isInternalMcpRequest(request, url)) return notFound(requestId, url.pathname);
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return await handleResolveAgentToken(request, env, requestId);
    }

    // KY-1: pictures of a recording, deleted with it (meetings-worker).
    if (url.pathname === INTERNAL_FILES_DELETE_PATH) {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return await handleDeleteFiles(request, env, requestId, execution);
    }

    // KT-2: a teamspace's people changed (membership-worker).
    if (url.pathname === INTERNAL_TEAMSPACES_RECHECK_PATH) {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return await handleRecheckTeamspaces(request, env, requestId, execution);
    }

    // KU-7: pull requests changed (integrations-worker).
    if (url.pathname === GITHUB_PULL_REQUESTS_CHANGED_PATH) {
      if (request.method !== "POST") return methodNotAllowed(requestId);
      return await handlePullRequestsChanged(request, env, requestId, execution);
    }

    const inboxMatch = url.pathname.match(INBOX_RE);
    if (inboxMatch) {
      const actor = resolveActor(request);
      if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      // An agent has no inbox: a request through a connection reads as not found.
      if (request.headers.get("x-agent-connection-id")) return errorResponse("not_found", "Not found", 404, requestId);
      return await handleInbox({ request, env, requestId, actor, execution }, inboxMatch[1]!, inboxMatch[2] ?? "");
    }

    // KS-9: a published page, for anyone: no session, and no actor header is read.
    if (url.pathname.startsWith(PUBLIC_PAGE_PREFIX)) {
      if (request.method !== "GET") return methodNotAllowed(requestId);
      return await handlePublicPage(env, requestId, url.pathname.slice(PUBLIC_PAGE_PREFIX.length));
    }

    // KS-7: what was shared with the caller, across workspaces (a guest's way in).
    if (url.pathname === "/v1/shared-with-me") {
      const actor = resolveActor(request);
      if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      if (request.headers.get("x-agent-connection-id")) return errorResponse("not_found", "Not found", 404, requestId);
      if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
      return await handleSharedWithMe({ request, env, requestId, actor, execution });
    }

    const myTasksMatch = url.pathname.match(MY_TASKS_RE);
    if (myTasksMatch) {
      const actor = resolveActor(request);
      if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      if (request.headers.get("x-agent-connection-id")) return errorResponse("not_found", "Not found", 404, requestId);
      return await handleMyTasks({ request, env, requestId, actor, execution }, myTasksMatch[1]!);
    }

    const scoped = url.pathname.match(ORG_SCOPED_RE);
    if (!scoped) return notFound(requestId, url.pathname);
    const matched = match(scoped[2]!, scoped[3]);
    if (!matched) return notFound(requestId, url.pathname);

    // An unknown organization is a 404, never a 400: the baseline does not
    // say which part of a path it did not like.
    const orgId = parseOrgPublicId(scoped[1]!);
    if (!orgId) return errorResponse("not_found", "Not found", 404, requestId);

    const resource = scoped[2]!;
    const method = request.method as Method;
    if (matched.collection) {
      const handler = matched.collection[method];
      if (!handler) return methodNotAllowed(requestId);
      const baseActor = resolveActor(request);
      if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
      if (actor instanceof Response) return actor;
      return await handler({ request, env, requestId, actor, orgId, execution });
    }

    if (matched.file) {
      const { handlers, publicId } = matched.file;
      const handler = handlers[method];
      if (!handler) return methodNotAllowed(requestId);
      const baseActor = resolveActor(request);
      if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
      if (actor instanceof Response) return actor;
      const fileId = parseFilePublicId(publicId);
      if (!fileId) return pageNotFound(requestId);
      return await handler({ request, env, requestId, actor, orgId, execution }, fileId);
    }

    if (matched.importJob) {
      const { handlers, publicId } = matched.importJob;
      const handler = handlers[method];
      if (!handler) return methodNotAllowed(requestId);
      const baseActor = resolveActor(request);
      if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
      if (actor instanceof Response) return actor;
      const jobId = parseImportJobPublicId(publicId);
      if (!jobId) return pageNotFound(requestId);
      return await handler({ request, env, requestId, actor, orgId, execution }, jobId);
    }

    if (matched.teamspace) {
      const { handlers, publicId } = matched.teamspace;
      const handler = handlers[method];
      if (!handler) return methodNotAllowed(requestId);
      const baseActor = resolveActor(request);
      if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
      if (actor instanceof Response) return actor;
      const projectId = parseTeamspacePublicId(publicId);
      if (!projectId) return errorResponse("not_found", "Not found", 404, requestId);
      return await handler({ request, env, requestId, actor, orgId, execution }, projectId);
    }

    if (matched.agentConnection) {
      const { handlers, publicId } = matched.agentConnection;
      const handler = handlers[method];
      if (!handler) return methodNotAllowed(requestId);
      const baseActor = resolveActor(request);
      if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
      if (actor instanceof Response) return actor;
      const connectionId = parseAgentConnectionPublicId(publicId);
      if (!connectionId) return pageNotFound(requestId);
      return await handler({ request, env, requestId, actor, orgId, execution }, connectionId);
    }

    if (matched.synced) {
      const { handlers, publicId } = matched.synced;
      const handler = handlers[method];
      if (!handler) return methodNotAllowed(requestId);
      const baseActor = resolveActor(request);
      if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
      if (actor instanceof Response) return actor;
      const syncedId = parseSyncedPublicId(publicId);
      if (!syncedId) return errorResponse("not_found", "Not found", 404, requestId);
      return await handler({ request, env, requestId, actor, orgId, execution }, syncedId);
    }

    if (matched.pageBlock) {
      const { handlers, publicId, blockId } = matched.pageBlock;
      const handler = handlers[method];
      if (!handler) return methodNotAllowed(requestId);
      const baseActor = resolveActor(request);
      if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
      if (actor instanceof Response) return actor;
      const pageId = parsePagePublicId(publicId);
      if (!pageId) return pageNotFound(requestId);
      return await handler({ request, env, requestId, actor, orgId, execution }, pageId, blockId);
    }

    const { handlers, publicId } = matched.page!;
    const handler = handlers[method];
    if (!handler) return methodNotAllowed(requestId);
    const baseActor = resolveActor(request);
    if (!baseActor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
    const actor = await attachAgentContext(request, env, orgId, baseActor, resource, requestId);
    if (actor instanceof Response) return actor;
    const pageId = parsePagePublicId(publicId);
    if (!pageId) return pageNotFound(requestId);
    return await handler({ request, env, requestId, actor, orgId, execution }, pageId);
  } catch (err) {
    if (err instanceof AccessUnavailableError) return errorResponse("internal_error", "Service unavailable", 503, requestId);
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
