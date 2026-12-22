/**
 * Webhook delivery dispatcher — event fanout, subscription matching,
 * HMAC-SHA256 signing, HTTP delivery with exponential backoff retry.
 *
 * Entry points:
 *   - dispatchNewEvents(): poll event_log per org, fan out to matching subscriptions
 *   - retryFailedDeliveries(): pick up retryable attempts and redeliver
 */

import type { CiphertextEnvelope, EncryptionAdapter } from "./encryption.js";
import type { WebhookRepository, WebhookDeliveryAttempt, EndpointForDelivery } from "@saas/db/webhooks";
import type { EventsRepository, StoredEvent } from "@saas/db/events";
import { WEBHOOK_USER_AGENT } from "./app-config";
import { isDeliverableUrl } from "./endpoint-url.js";

// ── Constants ────────────────────────────────────────────────

const EVENTS_PER_BATCH = 50;
/** Workspaces (or endpoints, for retries) served at the same time. */
const ORGS_AT_ONCE = 4;
/** What one workspace may take of a run, which starts every minute. */
const ORG_BUDGET_MS = 20_000;
/** An event is stamped a moment before it is written: younger ones wait for the next run. */
const SETTLE_MS = 5_000;
/** How far the cursor may fall behind while nothing matches. */
const CURSOR_LAG_MS = 10 * 60_000;
const MAX_RETRIES = 5;
const RETRY_BASE_SECONDS = 30;
const DELIVERY_TIMEOUT_MS = 10_000;
const MAX_RETRY_BATCH = 100;

/**
 * V1 threshold: after this many consecutive terminal delivery failures
 * for the same endpoint, the endpoint is automatically disabled.
 */
export const AUTO_DISABLE_FAILURE_THRESHOLD = 5;

/**
 * Event types that are suppressed from webhook delivery fanout to prevent
 * recursive loops. Delivering these events could produce new delivery attempts
 * which in turn emit new lifecycle events, creating unbounded recursion.
 */
export const WEBHOOK_LIFECYCLE_EVENT_TYPES = new Set([
  "webhook.delivery_succeeded",
  "webhook.delivery_failed",
  "webhook.disabled",
]);

// ── Signing ──────────────────────────────────────────────────

/**
 * Compute HMAC-SHA256 signature for a webhook payload.
 * Returns hex-encoded signature with `sha256=` prefix (GitHub-style).
 */
async function computeSignature(stored: string, timestamp: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  // KU-3: the key is the secret as its owner was shown it, `whsec_…`, which is
  // what @saas/webhook-verifier is given.
  const keyData = encoder.encode(stored.startsWith("whsec_") ? stored : `whsec_${stored}`);
  const key = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const message = encoder.encode(`${timestamp}.${body}`);
  const sig = await crypto.subtle.sign("HMAC", key, message);
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256=${hex}`;
}

// ── Retry schedule ───────────────────────────────────────────

function nextRetryAt(attemptNumber: number): Date | null {
  if (attemptNumber >= MAX_RETRIES) return null;
  // Exponential backoff: 30s, 120s, 480s, 1920s, ...
  const delaySeconds = RETRY_BASE_SECONDS * Math.pow(4, attemptNumber - 1);
  return new Date(Date.now() + delaySeconds * 1000);
}

// ── Lifecycle event helpers ──────────────────────────────────

/**
 * Check whether an event type is a webhook lifecycle event that must be
 * excluded from delivery fanout to prevent recursion.
 */
export function isWebhookLifecycleEvent(eventType: string): boolean {
  return WEBHOOK_LIFECYCLE_EVENT_TYPES.has(eventType);
}

/**
 * Build a safe metadata payload for a delivery lifecycle event.
 * Excludes secrets, raw responses, stack traces, and customer data.
 */
export function buildDeliveryLifecyclePayload(attempt: WebhookDeliveryAttempt): Record<string, unknown> {
  return {
    delivery_attempt_id: attempt.id,
    endpoint_id: attempt.endpointId,
    subscription_id: attempt.subscriptionId,
    source_event_id: attempt.eventId,
    source_event_type: attempt.eventType,
    http_status_code: attempt.httpStatusCode ?? null,
    failure_reason: attempt.failureReason ?? null,
    attempt_number: attempt.attemptNumber,
    completed_at: attempt.completedAt?.toISOString() ?? null,
  };
}

/**
 * Emit a delivery lifecycle event (success or failure).
 * Failures in event emission are swallowed — they must never cause
 * an additional customer HTTP call or duplicate delivery attempt.
 */
async function emitDeliveryLifecycleEvent(
  ctx: DeliveryContext,
  attempt: WebhookDeliveryAttempt,
  type: "webhook.delivery_succeeded" | "webhook.delivery_failed",
): Promise<void> {
  try {
    const now = new Date();
    await ctx.eventsRepo.appendEvent({
      id: crypto.randomUUID(),
      type,
      version: 1,
      source: "webhooks-worker",
      occurredAt: now,
      actorType: "system",
      actorId: "webhooks-worker",
      orgId: attempt.orgId,
      subjectKind: "webhook_delivery_attempt",
      subjectId: attempt.id,
      requestId: crypto.randomUUID(),
      causationId: attempt.eventId,
      idempotencyKey: `${type}:${attempt.id}`,
      payload: buildDeliveryLifecyclePayload(attempt),
    });
  } catch {
    // Lifecycle event append failure must not affect delivery.
    // Swallow error — the delivery attempt status is already recorded.
  }
}

/**
 * Check whether an endpoint should be auto-disabled based on consecutive
 * terminal failures, and if so, disable it and emit an auditable event.
 * Idempotent: if the endpoint is already disabled, this is a no-op.
 */
async function maybeAutoDisableEndpoint(
  ctx: DeliveryContext,
  orgId: string,
  endpointId: string,
): Promise<void> {
  try {
    const streakResult = await ctx.webhookRepo.countConsecutiveEndpointFailures(orgId, endpointId);
    if (!streakResult.ok || streakResult.value < AUTO_DISABLE_FAILURE_THRESHOLD) return;

    // Disable endpoint — disableEndpoint already guards status = 'active',
    // so concurrent/repeated calls for an already-disabled endpoint are no-ops (returns not_found).
    const disableResult = await ctx.webhookRepo.disableEndpoint(orgId, endpointId, {
      reason: "repeated_delivery_failures",
    });
    if (!disableResult.ok) return; // Already disabled or not found — idempotent

    // Emit auditable webhook.disabled event
    const now = new Date();
    const eventId = crypto.randomUUID();
    await ctx.eventsRepo.appendEventWithAudit({
      event: {
        id: eventId,
        type: "webhook.disabled",
        version: 1,
        source: "webhooks-worker",
        occurredAt: now,
        actorType: "system",
        actorId: "webhooks-worker",
        orgId,
        subjectKind: "webhook_endpoint",
        subjectId: endpointId,
        requestId: crypto.randomUUID(),
        idempotencyKey: `webhook.disabled:auto:${endpointId}`,
        payload: {
          endpoint_id: endpointId,
          reason: "repeated_delivery_failures",
          failure_threshold: AUTO_DISABLE_FAILURE_THRESHOLD,
        },
      },
      audit: {
        id: crypto.randomUUID(),
        category: "webhooks",
        description: `Webhook endpoint auto-disabled after ${AUTO_DISABLE_FAILURE_THRESHOLD} consecutive delivery failures`,
      },
    });
  } catch {
    // Auto-disable failure must not affect delivery processing.
  }
}

// ── Delivery ─────────────────────────────────────────────────

export interface DeliveryContext {
  webhookRepo: WebhookRepository;
  eventsRepo: EventsRepository;
  encryption: EncryptionAdapter | null;
  /** Whether a page's name must stay out of what is sent, asked at the moment of sending. */
  isPageHidden?: (orgId: string, pageId: string) => Promise<boolean>;
}

const PAGE_ID_RE = /^page_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/;
/** Payload fields that say what a page holds or is called. */
const TELLING_FIELDS = ["title", "name", "fileName", "label", "changes"] as const;

/**
 * The payload as it may be sent now. Names were left out when the event was
 * written if the page was restricted then; it may have been restricted since,
 * and a retry or a replay can come weeks later. When that cannot be told,
 * they are left out.
 */
async function payloadToSend(ctx: DeliveryContext, event: StoredEvent): Promise<Record<string, unknown>> {
  const { payload } = event;
  if (!ctx.isPageHidden || !TELLING_FIELDS.some((f) => payload[f] != null)) return payload;
  const named = PAGE_ID_RE.exec(String(payload.pageId ?? payload.databaseId ?? payload.parentId ?? ""));
  const pageId = event.subjectKind === "page" ? event.subjectId : named ? named.slice(1).join("-") : null;
  if (!pageId) return payload;
  const hidden = await ctx.isPageHidden(event.orgId, pageId).catch(() => true);
  if (!hidden) return payload;
  return Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, (TELLING_FIELDS as readonly string[]).includes(k) ? null : v]));
}

async function deliverAttempt(
  ctx: DeliveryContext,
  attempt: WebhookDeliveryAttempt,
  event: StoredEvent | null,
  endpoint: EndpointForDelivery | null,
): Promise<"done" | "timeout"> {
  // Resolve endpoint if not pre-fetched
  if (!endpoint) {
    const epResult = await ctx.webhookRepo.getEndpointForDelivery(attempt.orgId, attempt.endpointId);
    if (!epResult.ok) {
      await ctx.webhookRepo.updateDeliveryAttempt(attempt.orgId, attempt.id, {
        status: "failed",
        failureReason: "endpoint_not_found",
        completedAt: new Date(),
      });
      return "done";
    }
    endpoint = epResult.value;
  }

  if (endpoint.status !== "active") {
    await ctx.webhookRepo.updateDeliveryAttempt(attempt.orgId, attempt.id, {
      status: "failed",
      failureReason: "endpoint_disabled",
      completedAt: new Date(),
    });
    return "done";
  }

  // Build payload
  // KU-3: a retry has only the attempt. Without its event the receiver got
  // `data: {}`, so the event is read back; one that is gone still delivers.
  if (!event) {
    const found = await ctx.eventsRepo.getEventById(attempt.orgId, attempt.eventId);
    if (found.ok) event = found.value;
  }
  // Unix seconds, as @saas/webhook-verifier reads it.
  const now = new Date();
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const payload = JSON.stringify({
    id: attempt.eventId,
    type: attempt.eventType,
    occurred_at: event?.occurredAt.toISOString() ?? now.toISOString(),
    data: event ? await payloadToSend(ctx, event) : {},
  });

  // Sign if secret available
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": WEBHOOK_USER_AGENT,
    "X-Webhook-ID": attempt.id,
    "X-Webhook-Timestamp": timestamp,
  };

  // An endpoint with a secret is never sent an unsigned event: the delivery fails and is tried again.
  let unsigned = false;
  if (endpoint.secretCiphertext) {
    try {
      const envelope = JSON.parse(endpoint.secretCiphertext) as CiphertextEnvelope;
      const secret = await ctx.encryption!.decrypt(envelope);
      headers["X-Webhook-Signature"] = await computeSignature(secret, timestamp, payload);
    } catch {
      unsigned = true;
    }

    // Dual-signature grace window (B5): if the endpoint was rotated recently
    // and the previous secret has not yet expired, attach a parallel
    // X-Webhook-Signature-Previous header so subscribers can keep verifying
    // with the old key while they roll over. Failures here are best-effort —
    // they MUST NOT block delivery and MUST NOT leak secret material.
    if (
      endpoint.previousSecretCiphertext &&
      endpoint.previousSecretExpiresAt &&
      Date.parse(endpoint.previousSecretExpiresAt) > Date.now()
    ) {
      try {
        const prevEnvelope = JSON.parse(endpoint.previousSecretCiphertext) as CiphertextEnvelope;
        const prevSecret = await ctx.encryption!.decrypt(prevEnvelope);
        const prevSignature = await computeSignature(prevSecret, timestamp, payload);
        headers["X-Webhook-Signature-Previous"] = prevSignature;
      } catch {
        // Previous-secret decryption failure is silent: the primary signature
        // is still attached, and we never expose the raw failure to the wire.
      }
    }
  }

  // Deliver. The host is asked about here too: an endpoint saved before KU-3
  // was only checked for `https://`.
  try {
    if (!isDeliverableUrl(endpoint.url)) throw new Error("url_not_allowed");
    if (unsigned) throw new Error("signing_unavailable");
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);

    const response = await fetch(endpoint.url, {
      method: "POST",
      headers,
      body: payload,
      signal: controller.signal,
      // A redirect is a failed delivery: it would send the event somewhere nobody configured.
      redirect: "manual",
    });

    clearTimeout(timeoutId);
    // Nothing reads the answer; left open it would hold one of the run's connections.
    await response.body?.cancel().catch(() => undefined);

    if (response.status >= 200 && response.status < 300) {
      const updatedResult = await ctx.webhookRepo.updateDeliveryAttempt(attempt.orgId, attempt.id, {
        status: "success",
        httpStatusCode: response.status,
        attemptNumber: attempt.attemptNumber,
        completedAt: new Date(),
        nextRetryAt: null,
      });
      // Emit success lifecycle event
      if (updatedResult.ok) {
        await emitDeliveryLifecycleEvent(ctx, updatedResult.value, "webhook.delivery_succeeded");
      }
    } else {
      // Non-2xx — schedule retry or fail permanently
      const retry = nextRetryAt(attempt.attemptNumber);
      const updatedResult = await ctx.webhookRepo.updateDeliveryAttempt(attempt.orgId, attempt.id, {
        status: retry ? "retrying" : "failed",
        httpStatusCode: response.status,
        failureReason: `HTTP ${response.status}`,
        attemptNumber: attempt.attemptNumber + 1,
        nextRetryAt: retry,
        completedAt: retry ? null : new Date(),
      });
      // If terminal failure, emit failure lifecycle event and check auto-disable
      if (!retry && updatedResult.ok) {
        await emitDeliveryLifecycleEvent(ctx, updatedResult.value, "webhook.delivery_failed");
        await maybeAutoDisableEndpoint(ctx, attempt.orgId, attempt.endpointId);
      }
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : "unknown_error";
    const isTimeout = reason.includes("abort");
    const retry = nextRetryAt(attempt.attemptNumber);
    const updatedResult = await ctx.webhookRepo.updateDeliveryAttempt(attempt.orgId, attempt.id, {
      status: retry ? "retrying" : "failed",
      failureReason: isTimeout ? "timeout" : reason,
      attemptNumber: attempt.attemptNumber + 1,
      nextRetryAt: retry,
      completedAt: retry ? null : new Date(),
    });
    // If terminal failure, emit failure lifecycle event and check auto-disable
    if (!retry && updatedResult.ok) {
      await emitDeliveryLifecycleEvent(ctx, updatedResult.value, "webhook.delivery_failed");
      await maybeAutoDisableEndpoint(ctx, attempt.orgId, attempt.endpointId);
    }
    if (isTimeout) return "timeout";
  }
  return "done";
}

// ── Fanout ────────────────────────────────────────────────────

/** Runs `work` over `items`, at most `width` at a time. A Worker has six connections to share. */
async function pool<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(width, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

export async function dispatchNewEvents(ctx: DeliveryContext): Promise<{ dispatched: number; errors: number }> {
  const orgsResult = await ctx.webhookRepo.listActiveOrgIds();
  if (!orgsResult.ok) return { dispatched: 0, errors: 1 };
  const total = { dispatched: 0, errors: 0 };
  await pool(orgsResult.value, ORGS_AT_ONCE, async (orgId) => {
    try {
      const { dispatched, errors } = await dispatchOrg(ctx, orgId);
      total.dispatched += dispatched;
      total.errors += errors;
    } catch {
      total.errors++;
    }
  });
  return total;
}

/** One workspace's new events, batch after batch until none is left or its time is up. */
async function dispatchOrg(ctx: DeliveryContext, orgId: string): Promise<{ dispatched: number; errors: number }> {
  let dispatched = 0;
  const started = Date.now();
  // An endpoint that did not answer is left alone for the rest of the run, so
  // it cannot hold up the workspace's other endpoints.
  const silent = new Set<string>();

  const scope = await ctx.webhookRepo.getDispatchScope(orgId);
  const cursor = await ctx.webhookRepo.getDispatchCursor(orgId);
  if (!scope.ok || !cursor.ok) return { dispatched, errors: 1 };
  if (scope.value.eventTypes.length === 0) return { dispatched, errors: 0 };

  let after = { at: cursor.value.lastOccurredAt ?? "", id: cursor.value.lastEventId ?? "" };
  // Nobody wants what happened before they subscribed.
  if (after.at < scope.value.since) after = { at: scope.value.since, id: "" };
  const until = new Date(started - SETTLE_MS).toISOString();

  while (Date.now() - started < ORG_BUDGET_MS) {
    const events = await ctx.eventsRepo.queryEventsByOrg(orgId, after.at, after.id, EVENTS_PER_BATCH, {
      types: scope.value.eventTypes,
      except: [...WEBHOOK_LIFECYCLE_EVENT_TYPES],
      until,
    });
    if (!events.ok) return { dispatched, errors: 1 };

    let last: StoredEvent | null = null;
    let failed = false;
    for (const event of events.value) {
      if (Date.now() - started >= ORG_BUDGET_MS) break;
      // The query leaves these out; delivering one would make another, without end.
      if (!isWebhookLifecycleEvent(event.type)) {
        const sent = await dispatchEvent(ctx, orgId, event, silent);
        // The cursor stops before an event that could not be looked up, so the next run takes it again.
        if (sent === null) {
          failed = true;
          break;
        }
        dispatched += sent;
      }
      last = event;
    }
    if (last) {
      after = { at: last.occurredAt.toISOString(), id: last.id };
      await ctx.webhookRepo.advanceDispatchCursor(orgId, after.id, after.at);
    }
    if (failed) return { dispatched, errors: 1 };
    if (events.value.length < EVENTS_PER_BATCH) {
      // Everything up to `until` has been looked at. Now and then the cursor
      // says so, or a quiet subscription reads the same rows each minute.
      if (!last && Date.parse(until) - (Date.parse(after.at) || 0) > CURSOR_LAG_MS && after.at < until) {
        await ctx.webhookRepo.advanceDispatchCursor(orgId, "~", until);
      }
      break;
    }
  }
  return { dispatched, errors: 0 };
}

/** Sends one event to each endpoint that wants it, once. Null when that could not be told. */
async function dispatchEvent(ctx: DeliveryContext, orgId: string, event: StoredEvent, silent: Set<string>): Promise<number | null> {
  const subs = await ctx.webhookRepo.findMatchingSubscriptions(orgId, event.type, event.projectId, event.occurredAt.toISOString());
  if (!subs.ok) return null;
  let sent = 0;
  const seen = new Set<string>();
  for (const sub of subs.value) {
    // `page.*` and `page.created` on one endpoint are one delivery.
    if (seen.has(sub.endpointId)) continue;
    seen.add(sub.endpointId);
    const created = await ctx.webhookRepo.createDeliveryAttempt({
      id: crypto.randomUUID(),
      orgId,
      endpointId: sub.endpointId,
      subscriptionId: sub.id,
      eventId: event.id,
      eventType: event.type,
      idempotencyKey: `${sub.endpointId}:${event.id}:1`,
    });
    if (!created.ok) {
      if (created.error.kind === "conflict") continue; // an earlier run has it
      return null;
    }
    if (silent.has(sub.endpointId)) await postpone(ctx, created.value);
    else if ((await deliverAttempt(ctx, created.value, event, null)) === "timeout") silent.add(sub.endpointId);
    sent++;
  }
  return sent;
}

/** Leaves a delivery for a later run without counting a try. */
async function postpone(ctx: DeliveryContext, attempt: WebhookDeliveryAttempt): Promise<void> {
  await ctx.webhookRepo.updateDeliveryAttempt(attempt.orgId, attempt.id, {
    status: "retrying",
    failureReason: "timeout",
    nextRetryAt: new Date(Date.now() + RETRY_BASE_SECONDS * 1000),
  });
}

// ── Retry ────────────────────────────────────────────────────

export async function retryFailedDeliveries(ctx: DeliveryContext): Promise<{ retried: number; errors: number }> {
  const total = { retried: 0, errors: 0 };
  const started = Date.now();
  const result = await ctx.webhookRepo.listRetryableDeliveries(MAX_RETRY_BATCH);
  if (!result.ok) return { retried: 0, errors: 1 };

  // One endpoint's deliveries follow each other; endpoints do not wait for one another.
  const byEndpoint = new Map<string, WebhookDeliveryAttempt[]>();
  for (const a of result.value) byEndpoint.set(a.endpointId, [...(byEndpoint.get(a.endpointId) ?? []), a]);
  await pool([...byEndpoint.values()], ORGS_AT_ONCE, async (attempts) => {
    for (const attempt of attempts) {
      if (Date.now() - started >= ORG_BUDGET_MS) return;
      try {
        // Two runs can overlap: only one may send it.
        const claimed = await ctx.webhookRepo.claimDelivery(attempt);
        if (!claimed.ok) {
          total.errors++;
          continue;
        }
        if (!claimed.value) continue;
        total.retried++;
        if ((await deliverAttempt(ctx, attempt, null, null)) === "timeout") return;
      } catch {
        total.errors++;
      }
    }
  });
  return total;
}

// ── Manual replay ─────────────────────────────────────────────

/**
 * Manually replay a past delivery attempt: create a FRESH delivery attempt for
 * the same `(endpointId, subscriptionId, eventId, eventType)` and deliver it
 * through the single `deliverAttempt` chokepoint.
 *
 * Like the automatic `retryFailedDeliveries()` path, a replay resends the full
 * original payload. When the original event is no longer present, the delivery
 * still proceeds with `data:{}` rather than failing the replay.
 *
 * The new attempt:
 *   - gets a fresh uuid and starts at `attemptNumber = 1` (the
 *     `createDeliveryAttempt` column default — symmetric to a first dispatch).
 *   - uses a replay-distinct idempotency key
 *     `${subscriptionId}:${eventId}:replay:${newAttemptId}` that can NEVER
 *     collide with the dispatch key `${subscriptionId}:${eventId}:1` or another
 *     replay (the new uuid is unique).
 *   - flows through `deliverAttempt`, inheriting ALL existing semantics
 *     unchanged: endpoint resolution, the `status!=='active'` →
 *     `endpoint_disabled` terminal gate, HMAC signing + dual-signature grace
 *     window, retry/backoff scheduling, success/failure lifecycle events, and
 *     the consecutive-failure auto-disable check.
 *
 * Returns the new attempt's post-delivery row (re-read to capture the terminal
 * status). `create_failed` is returned only when the initial insert fails.
 */
export async function replayDeliveryAttempt(
  ctx: DeliveryContext,
  original: WebhookDeliveryAttempt,
  event: StoredEvent | null,
): Promise<
  | { ok: true; value: WebhookDeliveryAttempt }
  | { ok: false; error: "create_failed" }
> {
  const newAttemptId = crypto.randomUUID();
  const idempotencyKey = `${original.subscriptionId}:${original.eventId}:replay:${newAttemptId}`;

  const createResult = await ctx.webhookRepo.createDeliveryAttempt({
    id: newAttemptId,
    orgId: original.orgId,
    endpointId: original.endpointId,
    subscriptionId: original.subscriptionId,
    eventId: original.eventId,
    eventType: original.eventType,
    idempotencyKey,
  });
  if (!createResult.ok) {
    return { ok: false, error: "create_failed" };
  }

  // Single delivery chokepoint — do NOT fork a second delivery path.
  await deliverAttempt(ctx, createResult.value, event, null);

  // Re-read to surface the post-delivery terminal status to the caller. If the
  // read-back fails (infra), the delivery still happened; fall back to the
  // freshly-created (pending) row rather than reporting a replay failure.
  const finalResult = await ctx.webhookRepo.getDeliveryAttempt(original.orgId, newAttemptId);
  if (!finalResult.ok) {
    return { ok: true, value: createResult.value };
  }
  return { ok: true, value: finalResult.value };
}
