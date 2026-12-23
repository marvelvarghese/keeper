// `@saas/sdk` — Keeper TypeScript SDK.
//
// Stable public surface:
//   - `Keeper`              → the client class
//   - Per-resource clients reachable via `client.<resource>`
//   - typed error hierarchy from `./errors`
//   - request/response types re-exported from `@saas/contracts`
//
// The transport (`Transport`, `generateRequestId`) is exported for advanced
// callers (custom retry middleware, alt resource fan-out) but the typical
// integration path is the `Keeper` class.

import { AgentConnectClient, AgentsClient } from "./agents.js";
import { ApiKeysClient } from "./apiKeys.js";
import { AuthClient } from "./auth.js";
import { IntegrationsClient } from "./integrations.js";
import { ChatsClient } from "./chats.js";
import { FollowUpsClient } from "./followUps.js";
import { MeetingsClient } from "./meetings.js";
import { DatabasesClient } from "./databases.js";
import { BillingClient } from "./billing.js";
import { ConfigClient } from "./config.js";
import { EnvironmentsClient } from "./environments.js";
import { EventsClient } from "./events.js";
import { MembershipsClient } from "./memberships.js";
import { MeteringClient } from "./metering.js";
import { NotificationsClient } from "./notifications.js";
import { OrganizationsClient } from "./organizations.js";
import { PagesClient } from "./pages.js";
import { SharingClient } from "./sharing.js";
import { ImportsClient } from "./imports.js";
import { GroupsClient } from "./groups.js";
import { ScimClient } from "./scim.js";
import { SsoClient } from "./sso.js";
import { TeamspacesClient } from "./teamspaces.js";
import { KnowledgeClient } from "./knowledge.js";
import { WorkspaceSettingsClient } from "./workspace-settings.js";
import { TemplatesClient } from "./templates.js";
import { PublicPagesClient } from "./public-pages.js";
import { ProjectsClient } from "./projects.js";
import { SecurityEventsClient } from "./securityEvents.js";
import { SlackClient } from "./slack.js";
import { WebhooksClient } from "./webhooks.js";
import { Transport, type ClientOptions } from "./transport.js";

export class Keeper {
  readonly organizations: OrganizationsClient;
  readonly projects: ProjectsClient;
  readonly environments: EnvironmentsClient;
  readonly memberships: MembershipsClient;
  readonly apiKeys: ApiKeysClient;
  readonly webhooks: WebhooksClient;
  /** KU-6: Slack channels automations can post to. */
  readonly slack: SlackClient;
  readonly metering: MeteringClient;
  readonly billing: BillingClient;
  readonly events: EventsClient;
  readonly securityEvents: SecurityEventsClient;
  readonly config: ConfigClient;
  readonly notifications: NotificationsClient;
  readonly auth: AuthClient;
  readonly integrations: IntegrationsClient;
  readonly pages: PagesClient;
  /** KS-7: shared-with-me, a workspace's shared pages and its guests. */
  readonly sharing: SharingClient;
  /** KS-9: published pages, with no credential. */
  readonly publicPages: PublicPagesClient;
  readonly agents: AgentsClient;
  readonly agentConnect: AgentConnectClient;
  readonly chats: ChatsClient;
  readonly followUps: FollowUpsClient;
  readonly meetings: MeetingsClient;
  /** KD-4: databases, their properties, views, rows and the query. */
  readonly databases: DatabasesClient;
  /** KR-4: import jobs (a zip of Markdown, or a Notion export). */
  readonly imports: ImportsClient;
  /** KR-7: templates — mark a page, list them, use one. */
  readonly templates: TemplatesClient;
  /** KT-2: teamspaces — list, create, change, archive, join. */
  readonly teamspaces: TeamspacesClient;
  /** KT-4: groups — list, create, change, their people, and their roles in teamspaces. */
  readonly groups: GroupsClient;
  /** KT-7: the tokens the workspace's identity provider provisions people with. */
  readonly scim: ScimClient;
  /** KT-6: the workspace's email domains and identity provider. */
  readonly sso: SsoClient;
  /** KT-5: what the workspace lets its people do. */
  readonly workspaceSettings: WorkspaceSettingsClient;
  /** KE-1: the member's own People, Companies and Tasks. */
  readonly knowledge: KnowledgeClient;
  /** Underlying HTTP transport. Exposed for advanced extension. */
  readonly transport: Transport;

  constructor(options: ClientOptions) {
    this.transport = new Transport(options);
    this.organizations = new OrganizationsClient(this.transport);
    this.projects = new ProjectsClient(this.transport);
    this.environments = new EnvironmentsClient(this.transport);
    this.memberships = new MembershipsClient(this.transport);
    this.apiKeys = new ApiKeysClient(this.transport);
    this.webhooks = new WebhooksClient(this.transport);
    this.slack = new SlackClient(this.transport);
    this.metering = new MeteringClient(this.transport);
    this.billing = new BillingClient(this.transport);
    this.events = new EventsClient(this.transport);
    this.securityEvents = new SecurityEventsClient(this.transport);
    this.config = new ConfigClient(this.transport);
    this.notifications = new NotificationsClient(this.transport);
    this.auth = new AuthClient(this.transport);
    this.integrations = new IntegrationsClient(this.transport);
    this.pages = new PagesClient(this.transport);
    this.sharing = new SharingClient(this.transport);
    this.publicPages = new PublicPagesClient(this.transport);
    this.agents = new AgentsClient(this.transport);
    this.agentConnect = new AgentConnectClient(this.transport);
    this.chats = new ChatsClient(this.transport);
    this.followUps = new FollowUpsClient(this.transport);
    this.meetings = new MeetingsClient(this.transport);
    this.databases = new DatabasesClient(this.transport);
    this.imports = new ImportsClient(this.transport);
    this.templates = new TemplatesClient(this.transport);
    this.teamspaces = new TeamspacesClient(this.transport);
    this.groups = new GroupsClient(this.transport);
    this.scim = new ScimClient(this.transport);
    this.sso = new SsoClient(this.transport);
    this.workspaceSettings = new WorkspaceSettingsClient(this.transport);
    this.knowledge = new KnowledgeClient(this.transport);
  }
}

// Resource clients (also reachable via `client.<resource>`).
export { OrganizationsClient } from "./organizations.js";
export { ProjectsClient } from "./projects.js";
export { EnvironmentsClient } from "./environments.js";
export { MembershipsClient, MAX_PAGE_SIZE } from "./memberships.js";
export type { PageQuery } from "./memberships.js";
export {
  ApiKeysClient,
  type ListApiKeysResponse,
  type GetApiKeyResponse,
  type CreateApiKeyResponse,
  type RevokeApiKeyResponse,
} from "./apiKeys.js";
export {
  WebhooksClient,
  type ListDeliveryAttemptsQuery,
  type DeliveryAttemptsPage,
} from "./webhooks.js";
export { MeteringClient } from "./metering.js";
export { BillingClient } from "./billing.js";
export {
  EventsClient,
  AUDIT_ITERATOR_MAX_PAGES,
  type AuditEntryFilters,
  type ListAuditEntriesQuery,
  type ListAuditEntriesResult,
} from "./events.js";
export {
  SecurityEventsClient,
  type ListSecurityEventsQuery,
  type SecurityEventsPage,
} from "./securityEvents.js";
export { ConfigClient, type ConfigScope } from "./config.js";
export { NotificationsClient } from "./notifications.js";
export { AuthClient } from "./auth.js";
export { IntegrationsClient, CalendarClient, MailClient } from "./integrations.js";
export { ImportsClient, type CreateImportOptions } from "./imports.js";
export { TemplatesClient } from "./templates.js";
export { GroupsClient } from "./groups.js";
export { ScimClient } from "./scim.js";
export { SsoClient } from "./sso.js";
export { KnowledgeClient } from "./knowledge.js";
export { WorkspaceSettingsClient } from "./workspace-settings.js";
export { TeamspacesClient, type ListTeamspacesQuery } from "./teamspaces.js";
export type {
  ListTemplatesResponse,
  MarkTemplateResponse,
  PublicTemplate,
  UnmarkTemplateResponse,
  UseTemplateRequest,
  UseTemplateResponse,
} from "@saas/contracts/templates";
export type {
  ImportErrorLine,
  ImportJobResponse,
  ImportSource,
  ImportState,
  ListImportJobsResponse,
  PublicImportJob,
} from "@saas/contracts/imports";
export {
  PagesClient,
  type ListPagesQuery,
  type ListTrashQuery,
  type ListRecentsQuery,
  type LibraryPageResult,
  type LibraryQuery,
  type PagesPage,
  type PageDoc,
  type SaveDocInput,
  type SavedDoc,
  type SaveDocOptions,
  type UploadFileOptions,
} from "./pages.js";
export { SharingClient } from "./sharing.js";
export { PublicPagesClient } from "./public-pages.js";
export { AgentConnectClient, AgentsClient } from "./agents.js";
export {
  MeetingsClient,
  MeetingTemplatesClient,
  type ListMeetingsQuery,
  type TranscriptQuery,
  type UploadAudioOptions,
} from "./meetings.js";
export { bytesToBase64, base64ToBytes } from "./base64.js";

// Transport surface.
export {
  Transport,
  generateRequestId,
  type AuthOption,
  type ClientOptions,
  type RequestOptions,
  type SuccessEnvelope,
} from "./transport.js";

// Typed error hierarchy.
export {
  KeeperError,
  BadRequestError,
  UnauthenticatedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  ValidationError,
  PreconditionFailedError,
  UnsupportedError,
  InternalError,
  RateLimitError,
  PageInTrashError,
  SchemaTooNewError,
  PageCycleError,
  DocTooLargeError,
  FileTooLargeError,
  UnsupportedMediaError,
  decodeError,
  type ErrorEnvelope,
  type RateLimitWindow,
} from "./errors.js";

// Re-export contract types so consumers don't import `@saas/contracts` directly.
export type {
  PublicOrganization,
  CreateOrganizationRequest,
  CreateOrganizationResponse,
  GetOrganizationResponse,
  ListOrganizationsResponse,
  PublicMember,
  PublicMemberRoleAssignment,
  ListMembersResponse,
  InvitationRole,
  CreateInvitationRequest,
  CreateInvitationResponse,
  PublicInvitation,
  ListInvitationsResponse,
  RevokeInvitationResponse,
  UpdateMemberRoleRequest,
  UpdateMemberRoleResponse,
  RemoveMemberResponse,
  AcceptInvitationRequest,
  AcceptInvitationResponse,
  ListTeamspaceMembersResponse,
  PublicGroup,
  PublicTeamspaceGroup,
  PublicTeamspaceMember,
  RemoveTeamspaceMemberResponse,
  SetTeamspaceMemberRequest,
  SetTeamspaceMemberResponse,
  TeamspaceRole,
} from "@saas/contracts/membership";

export { ORGANIZATION_ROLES, TEAMSPACE_ROLES } from "@saas/contracts/membership";

export type {
  PublicProject,
  PublicEnvironment,
  CreateProjectRequest,
  CreateProjectResponse,
  GetProjectResponse,
  ListProjectsResponse,
  ArchiveProjectResponse,
  CreateEnvironmentRequest,
  CreateEnvironmentResponse,
  GetEnvironmentResponse,
  ListEnvironmentsResponse,
  ArchiveEnvironmentResponse,
} from "@saas/contracts/projects";

export type {
  PublicApiKey,
  PublicApiKeyServicePrincipal,
  PublicApiKeyCreateResult,
  PublicApiKeyRevokeResult,
  CreateApiKeyRequest,
} from "@saas/contracts/api-keys";

export type {
  PublicWebhookEndpoint,
  ListWebhookEndpointsResponse,
  GetWebhookEndpointResponse,
  CreateWebhookEndpointRequest,
  CreateWebhookEndpointResponse,
  UpdateWebhookEndpointRequest,
  UpdateWebhookEndpointResponse,
  EnableWebhookEndpointRequest,
  EnableWebhookEndpointResponse,
  DisableWebhookEndpointRequest,
  DisableWebhookEndpointResponse,
  DeleteWebhookEndpointResponse,
  RotateWebhookSecretResponse,
  PublicWebhookSubscription,
  ListWebhookSubscriptionsResponse,
  GetWebhookSubscriptionResponse,
  CreateWebhookSubscriptionRequest,
  CreateWebhookSubscriptionResponse,
  UpdateWebhookSubscriptionRequest,
  UpdateWebhookSubscriptionResponse,
  DeleteWebhookSubscriptionResponse,
  PublicWebhookDeliveryAttempt,
  ListWebhookDeliveryAttemptsResponse,
  GetWebhookDeliveryAttemptResponse,
  ReplayWebhookDeliveryRequest,
  ReplayWebhookDeliveryResponse,
} from "@saas/contracts/webhooks";

export type {
  RecordUsageRequest,
  RecordUsageResponse,
  PublicUsageRecord,
  IngestUsageBatchRequest,
  IngestUsageBatchResponse,
  GetUsageSummaryRequest,
  PublicUsageRollup,
  GetUsageSummaryResponse,
  CheckQuotaRequest,
  CheckQuotaResponse,
  ListQuotaViolationsRequest,
  PublicQuotaViolation,
  ListQuotaViolationsResponse,
} from "@saas/contracts/metering";

export type {
  PublicPlan,
  PublicPlanStatus,
  PublicBillingInterval,
  ListPlansRequest,
  ListPlansResponse,
  PublicBillingCustomer,
  PublicBillingCustomerStatus,
  GetBillingCustomerResponse,
  PublicSubscription,
  PublicSubscriptionStatus,
  PublicInvoice,
  PublicInvoiceStatus,
  ListInvoicesRequest,
  ListInvoicesResponse,
  PublicEntitlement,
  PublicEntitlementValueType,
  PublicEntitlementSource,
  GetEntitlementsRequest,
  GetEntitlementsResponse,
  GetBillingSummaryResponse,
} from "@saas/contracts/billing";

export type {
  PublicAuditEntry,
  ListAuditEntriesResponse,
  EventActorType,
} from "@saas/contracts/events";

export type {
  PublicSecurityEvent,
  SecurityEventListResponse,
} from "@saas/contracts/security-events";

export type {
  PublicSetting,
  ListSettingsResponse,
  CreateSettingRequest,
  UpdateSettingRequest,
  CreateSettingResponse,
  UpdateSettingResponse,
  PublicFeatureFlag,
  ListFeatureFlagsResponse,
  CreateFeatureFlagRequest,
  UpdateFeatureFlagRequest,
  CreateFeatureFlagResponse,
  UpdateFeatureFlagResponse,
  PublicSecretMetadata,
  ListSecretMetadataResponse,
  CreateSecretMetadataRequest,
  CreateSecretRequest,
  CreateSecretMetadataResponse,
  RotateSecretRequest,
  RotateSecretMetadataResponse,
  RevokeSecretMetadataResponse,
} from "@saas/contracts/config";

export type {
  NotificationChannel,
  NotificationCategory,
  NotificationStatus,
  NotificationSubjectKind,
  NotificationRecipient,
  EnqueueNotificationRequest,
  EnqueueNotificationResponse,
  GetNotificationResponse,
  NotificationDeliveryStatus,
  NotificationAttempt,
  NotificationCategoryPreferences,
  NotificationPreference,
  GetNotificationPreferencesQuery,
  GetNotificationPreferencesResponse,
  UpdateNotificationPreferencesRequest,
  UpdateNotificationPreferencesResponse,
  NotificationSuppressionReason,
  NotificationSuppression,
  SuppressRecipientRequest,
  SuppressRecipientResponse,
} from "@saas/contracts/notifications";

export type {
  PageKind,
  PageErrorCode,
  PublicPage,
  PublicPageCrumb,
  CreatePageRequest,
  CreatePageResponse,
  ListPagesResponse,
  GetPageResponse,
  UpdatePageRequest,
  UpdatePageResponse,
  TrashPageResponse,
  RestorePageResponse,
  PurgePageResponse,
  ListTrashResponse,
  GetPageDocResponse,
  MergePageDocRequest,
  MergePageDocResponse,
  PublicBlock,
  ListPageBlocksResponse,
  PublicFavorite,
  PutFavoriteResponse,
  DeleteFavoriteResponse,
  ListFavoritesResponse,
  PublicRecent,
  ListRecentsResponse,
  FileKind,
  CoverPreset,
  PublicFile,
  UploadFileResponse,
  GetFileResponse,
  SeedPageDocResponse,
  LinkPreviewRequest,
  LinkPreview,
  LinkPreviewResponse,
  AgentConnectionAction,
  AgentConnectionAccess,
  AgentConnectionVia,
  PublicAgentConnection,
  CreateAgentConnectionRequest,
  CreateAgentConnectionResponse,
  ListAgentConnectionsResponse,
  RevokeAgentConnectionResponse,
  AccessRole,
  AccessLevel,
  GrantPrincipal,
  PublicAccessEntry,
  GetPageAccessResponse,
  PutGrantRequest,
  PutGrantResponse,
  DeleteGrantResponse,
  PageRestrictionResponse,
  ReclaimPageResponse,
  RestrictedPagesResponse,
  SharedPagesResponse,
  PublicGuest,
  GuestsResponse,
  RemoveGuestResponse,
  SharedWithMeResponse,
  PutPublicLinkRequest,
  PublicLinkResponse,
  DeletePublicLinkResponse,
  PublicTreePage,
  PublicPageResponse,
} from "@saas/contracts/pages";

export {
  PAGE_DOC_FRAGMENT,
  PAGE_DOC_MAX_BYTES,
  PAGE_ERROR_CODES,
  FILE_MAX_BYTES,
  FILE_URL_TTL_SECONDS,
  FILE_URL_PREFIX,
  FILE_KINDS,
  COVER_PRESETS,
  AGENT_CONNECTION_ACTIONS,
  AGENT_CONNECTION_ACCESS,
  AGENT_CONNECTION_VIA,
  AGENT_CONNECTION_NAME_MAX_LENGTH,
  ACCESS_ROLES,
} from "@saas/contracts/pages";

export type {
  MeetingState,
  MeetingAction,
  PublicMeeting,
  CreateMeetingRequest,
  CreateMeetingResponse,
  GetMeetingResponse,
  ListMeetingsResponse,
  MeetingAudioContentType,
  TranscriptSource,
  TranscriptSegment,
  PublicAudioChunk,
  UploadAudioChunkResponse,
  StopMeetingResponse,
  GetTranscriptResponse,
  EnhanceRunState,
  EnhanceRunError,
  MeetingErrorCode,
  PublicEnhanceRun,
  EnhanceMeetingRequest,
  EnhanceMeetingResponse,
  ListEnhanceRunsResponse,
  UpdateMeetingRequest,
  UpdateMeetingResponse,
  PublicMeetingTemplate,
  ListMeetingTemplatesResponse,
  CreateMeetingTemplateRequest,
  UpdateMeetingTemplateRequest,
  MeetingTemplateResponse,
  DeleteMeetingTemplateResponse,
} from "@saas/contracts/meetings";

export {
  MEETING_STATES,
  MEETING_ACTIONS,
  MEETING_TITLE_MAX_LENGTH,
  MEETING_AUDIO_MAX_BYTES,
  MEETING_AUDIO_MAX_DURATION_MS,
  MEETING_AUDIO_MAX_SEQ,
  MEETING_AUDIO_CONTENT_TYPES,
  MEETING_AUDIO_DURATION_HEADER,
  MEETING_AUDIO_SECONDS_METRIC,
  TRANSCRIPT_DEFAULT_LIMIT,
  TRANSCRIPT_MAX_LIMIT,
  ENHANCED_NOTES_HEADING,
  MEETING_LLM_TOKENS_METRIC,
  ENHANCE_RUN_STATES,
  ENHANCE_RUN_ERRORS,
  ENHANCE_RUNS_LIST_LIMIT,
  MEETING_ERROR_CODES,
  BUILTIN_TEMPLATE_ID_PREFIX,
  DEFAULT_MEETING_TEMPLATE_ID,
  MEETING_TEMPLATE_NAME_MAX_LENGTH,
  MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH,
  MEETING_TEMPLATES_MAX_PER_WORKSPACE,
} from "@saas/contracts/meetings";

export type {
  CalendarProviderId,
  PublicCalendarAccount,
  ListCalendarAccountsResponse,
  ConnectCalendarRequest,
  ConnectCalendarResponse,
  CompleteCalendarRequest,
  CompleteCalendarResponse,
  DisconnectCalendarResponse,
  CalendarAttendee,
  CalendarEvent,
  CalendarResponseStatus,
  ListCalendarEventsResponse,
  MeetingCalendarEvent,
} from "@saas/contracts/calendar";

export {
  CALENDAR_PROVIDERS,
  CALENDAR_CONNECTED_PATH,
  CALENDAR_EVENTS_MAX_WINDOW_MS,
  MEETING_CALENDAR_ATTENDEES_MAX,
  calendarEventKey,
  isCalendarProvider,
} from "@saas/contracts/calendar";

export { ERROR_CODES, type ErrorCode } from "@saas/contracts/errors";

export type {
  LoginStartRequest,
  LoginStartResponse,
  LoginCompleteRequest,
  LoginCompleteResponse,
  SessionResponse,
  LogoutResponse,
  ProfileResponse,
  UpdateProfileRequest,
  AuthUser,
} from "@saas/contracts/auth";

// KD-4: databases.
export { DatabasesClient } from "./databases.js";
export type {
  PropertyConfig,
  PropertyType,
  PropertyValue,
  PublicDatabase,
  PublicProperty,
  PublicRow,
  PublicView,
  QueryDatabaseRequest,
  QueryDatabaseResponse,
  ViewConfig,
  ViewType,
} from "@saas/contracts/databases";
