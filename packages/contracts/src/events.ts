/**
 * Event envelope and audit contract types.
 *
 * These types match the durable event-envelope schema defined in
 * specs/core/contracts/event-envelope.schema.yaml. They are transport-safe,
 * package-safe, and contain no platform clients or database row types.
 */

// ---------------------------------------------------------------------------
// Actor
// ---------------------------------------------------------------------------

export type EventActorType = "user" | "service_principal" | "workflow" | "system";

export interface EventActor {
  type: EventActorType;
  id: string;
  sessionId?: string | null;
  ip?: string | null;
}

// ---------------------------------------------------------------------------
// Tenant
// ---------------------------------------------------------------------------

export interface EventTenant {
  orgId: string;
  projectId?: string | null;
  environmentId?: string | null;
}

// ---------------------------------------------------------------------------
// Subject
// ---------------------------------------------------------------------------

export interface EventSubject {
  kind: string;
  id: string;
  name?: string | null;
}

// ---------------------------------------------------------------------------
// Trace
// ---------------------------------------------------------------------------

export interface EventTrace {
  requestId: string;
  correlationId?: string | null;
  causationId?: string | null;
  idempotencyKey?: string | null;
}

// ---------------------------------------------------------------------------
// Audit metadata
// ---------------------------------------------------------------------------

export interface EventAuditMeta {
  redact?: string[];
}

// ---------------------------------------------------------------------------
// Event Envelope
// ---------------------------------------------------------------------------

export interface EventEnvelope {
  id: string;
  type: string;
  version: number;
  source: string;
  occurredAt: string;
  actor: EventActor;
  tenant: EventTenant;
  subject: EventSubject;
  trace: EventTrace;
  payload: Record<string, unknown>;
  audit?: EventAuditMeta;
}

// ---------------------------------------------------------------------------
// Audit Entry (immutable projection for querying)
// ---------------------------------------------------------------------------

export interface AuditEntry {
  id: string;
  eventId: string;
  orgId: string;
  projectId: string | null;
  environmentId: string | null;
  actorType: EventActorType;
  actorId: string;
  eventType: string;
  eventVersion: number;
  source: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string | null;
  category: string;
  description: string;
  occurredAt: string;
  requestId: string;
  correlationId: string | null;
  payload: Record<string, unknown>;
  redactPaths: string[];
}

// ---------------------------------------------------------------------------
// Audit Query Filters
// ---------------------------------------------------------------------------

export interface AuditQueryByOrg {
  orgId: string;
  category?: string;
  /** Filter by actor identity (the raw actor id recorded on the event). */
  actorId?: string;
  /** Filter by actor type (validated against the EventActorType set). */
  actorType?: EventActorType;
  /** Filter by subject/resource kind (e.g. "project", "member"). */
  subjectKind?: string;
  /** Filter by subject/resource id. */
  subjectId?: string;
  /** Filter by audit action / event type (e.g. "member.role_changed"). */
  eventType?: string;
  /** Inclusive lower bound on occurredAt (ISO-8601 ms Z). */
  from?: string;
  /** Inclusive upper bound on occurredAt (ISO-8601 ms Z). */
  to?: string;
  limit: number;
  cursor?: string | null;
}

export interface AuditQueryByTarget {
  orgId: string;
  subjectKind: string;
  subjectId: string;
  limit: number;
  cursor?: string | null;
}

// ---------------------------------------------------------------------------
// Public Audit Response (API boundary types)
// ---------------------------------------------------------------------------

export interface PublicAuditEntry {
  id: string;
  eventId: string;
  orgId: string;
  projectId: string | null;
  environmentId: string | null;
  actorType: EventActorType;
  actorId: string;
  /**
   * KT-5: the person's name, or their email when they have none. api-edge adds
   * it from identity-worker after events-worker authorized the list. Null for
   * an actor that is not a person, and when identity could not be asked.
   */
  actorName?: string | null;
  eventType: string;
  source: string;
  category: string;
  description: string;
  subject: {
    kind: string;
    id: string;
    name: string | null;
  };
  occurredAt: string;
  requestId: string;
  correlationId: string | null;
  payload: Record<string, unknown>;
}

export interface ListAuditEntriesResponse {
  data: {
    auditEntries: PublicAuditEntry[];
  };
  meta: {
    requestId: string;
    cursor: string | null;
  };
}

// ---------------------------------------------------------------------------
// Audit kinds (keeper-teams KT-5): the Type filter of Settings → Audit log
// ---------------------------------------------------------------------------

export const AUDIT_KINDS = ["pages", "sharing", "members", "teamspaces", "security"] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

/** Which entries a kind holds: those of its categories, but not `except`, and those of its event types. */
export interface AuditKindRule {
  categories: readonly string[];
  eventTypes: readonly string[];
  except: readonly string[];
}

const SHARING_EVENTS = [
  "page.shared",
  "page.unshared",
  "page.restricted",
  "page.unrestricted",
  "page.published",
  "page.unpublished",
  "page.access.reclaimed",
  "database.form.published",
  "database.form.unpublished",
  "workspace.unpublished",
] as const;
const AGENT_EVENTS = ["agent.connected", "agent.revoked"] as const;
/** Changes to webhooks, not their deliveries: those have a log of their own. */
const WEBHOOK_EVENTS = [
  "webhook_endpoint.created",
  "webhook_endpoint.updated",
  "webhook_endpoint.enabled",
  "webhook_endpoint.disabled",
  "webhook_endpoint.deleted",
  // Keeper turns an endpoint off after too many failures.
  "webhook.disabled",
  "webhook_endpoint.secret_rotated",
  "webhook_subscription.created",
  "webhook_subscription.updated",
  "webhook_subscription.deleted",
] as const;

export const AUDIT_KIND_RULES: Readonly<Record<AuditKind, AuditKindRule>> = {
  pages: { categories: ["pages"], eventTypes: [], except: [...SHARING_EVENTS, ...AGENT_EVENTS] },
  sharing: { categories: [], eventTypes: SHARING_EVENTS, except: [] },
  members: { categories: ["membership", "invitation", "groups"], eventTypes: [], except: [] },
  teamspaces: { categories: ["teamspaces", "projects"], eventTypes: [], except: [] },
  security: { categories: ["security", "api_keys", "support", "config", "integrations"], eventTypes: [...AGENT_EVENTS, ...WEBHOOK_EVENTS], except: [...SHARING_EVENTS] },
};
