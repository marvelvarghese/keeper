// The people in a meeting (keeper-consent KW-2, design §2): a link with which
// anyone sees, signed out, who is recording, and stops it for good.
//
//   POST …/meetings/{id}/participant-link     a new link, for whoever may record
//   GET  /v1/public/recordings/{token}        who, since when; nothing of the meeting
//   POST /v1/public/recordings/{token}/stop
//
// The public two reach this worker only from api-edge's public route, which
// limits them by address and token, reads no session, and puts the recorder's
// name in the place of their id. An unknown token, a malformed one and one
// whose recording is over answer the same 404.

import type { InternalRecordingResponse, ParticipantLinkResponse, StopPublicRecordingResponse } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createMeetingsRepository, createParticipantLinksRepository } from "@saas/db/meetings";
import { requestAutoNotes } from "../auto-notes.js";
import { resolveAudioStore } from "../audio/store.js";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse } from "../http.js";
import { LIVE_HALT_BUDGET_MS, LIVE_HALT_RETRY_MS, haltLiveSession } from "../live/client.js";
import { transcribePending } from "../transcription.js";
import { accessibleMeeting, refusesRecording, STOP_TRANSCRIBE_BUDGET_MS, transcriptionDeps } from "./audio.js";
import { unavailable, withRepository, type RouteContext } from "./meetings.js";

export const PUBLIC_RECORDING_RE = /^\/v1\/public\/recordings\/([0-9A-Za-z]{22})(\/stop)?$/;

/** How long the page of a recording that someone stopped still says so. */
export const STOPPED_SAID_FOR_MS = 24 * 60 * 60_000;

/** A link whose recording has been silent this long is dead: nobody pressed Stop, and nobody is recording. */
export const LINK_SILENT_MS = 24 * 60 * 60_000;

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** 22 base62 characters from 128 random bits. */
export function newParticipantToken(): string {
  let n = 0n;
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) n = (n << 8n) | BigInt(byte);
  let token = "";
  for (let i = 0; i < 22; i += 1) {
    token = BASE62[Number(n % 62n)]! + token;
    n /= 62n;
  }
  return token;
}

export async function hashParticipantToken(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ── The member's side ────────────────────────────────────────

export async function handleCreateParticipantLink(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    const refused = refusesRecording(requestId, meeting);
    if (refused) return refused;

    const token = newParticipantToken();
    const made = await createParticipantLinksRepository(createSqlExecutor(bindings.db)).createLink({
      tokenHash: await hashParticipantToken(token),
      orgId,
      meetingId,
      actor: actor.subjectId,
      at: new Date(),
    });
    if (!made.ok) return unavailable(requestId);
    if (!made.value) {
      // It stopped meanwhile, or has as many links as one meeting can.
      const now = await repo.getMeetingById(orgId, meetingId);
      const over = now.ok ? refusesRecording(requestId, now.value) : null;
      return over ?? errorResponse("conflict", "This recording has too many links", 409, requestId);
    }
    return successResponse({ token } satisfies ParticipantLinkResponse, requestId, 201);
  });
}

// ── The page's side ──────────────────────────────────────────

export interface PublicContext {
  env: Env;
  requestId: string;
  waitUntil(promise: Promise<unknown>): void;
}

export async function handlePublicRecording(ctx: PublicContext, token: string, stop: boolean): Promise<Response> {
  const { env, requestId } = ctx;
  const db = env.PLATFORM_DB;
  if (!db) return unavailable(requestId);
  const links = createParticipantLinksRepository(createSqlExecutor(db));
  const tokenHash = await hashParticipantToken(token);
  const now = new Date();

  if (stop) {
    const stopped = await links.stopWithLink(tokenHash, now, {
      // Someone in the meeting, whom Keeper does not know.
      actorType: "system",
      actorId: "meetings-worker",
      requestId,
    });
    if (!stopped.ok) return unavailable(requestId);
    if (stopped.value.length > 0) {
      // From here nothing is taken, whatever the recorder's app does. Closing
      // its socket tells it at once.
      await Promise.all(
        stopped.value.map(async ({ orgId, meetingId }) => {
          const told = await haltLiveSession(env, meetingId, LIVE_HALT_BUDGET_MS);
          ctx.waitUntil(
            (told ? Promise.resolve(true) : haltLiveSession(env, meetingId, LIVE_HALT_RETRY_MS))
              .then(() => finishStopped(env, db, orgId, meetingId))
              .catch(() => undefined),
          );
        }),
      );
      return successResponse({ state: "stopped" } satisfies StopPublicRecordingResponse, requestId);
    }
  }

  const found = await links.findLink(tokenHash);
  if (!found.ok) return unavailable(requestId);
  const link = found.value;
  if (link?.stoppedAt && now.getTime() - link.stoppedAt.getTime() < STOPPED_SAID_FOR_MS) {
    // Pressed again: perhaps because the recorder's socket could not be closed.
    if (stop) ctx.waitUntil(haltLiveSession(env, link.meetingId, LIVE_HALT_RETRY_MS));
    return successResponse({ state: "stopped" } satisfies StopPublicRecordingResponse, requestId);
  }
  // Pressed Stop, and it was over already: nothing to stop.
  if (!link?.recording || stop || now.getTime() - link.heardAt.getTime() >= LINK_SILENT_MS) return notFoundResponse(requestId);
  const data: InternalRecordingResponse = { state: "recording", recorderId: link.createdBy, since: link.since.toISOString(), heardAt: link.heardAt.toISOString(), ...(link.pictures ? { pictures: true } : {}) };
  return successResponse(data, requestId);
}

/** What the recorder's own Stop does after it: transcribe what had arrived, and the notes. */
async function finishStopped(env: Env, db: D1Database, orgId: Uuid, meetingId: Uuid): Promise<void> {
  const repo = createMeetingsRepository(createSqlExecutor(db));
  const store = resolveAudioStore(env);
  const deps = store ? transcriptionDeps(db, store, env) : null;
  if (deps) await transcribePending(deps, orgId, meetingId, STOP_TRANSCRIBE_BUDGET_MS);
  else await repo.finishIfTranscribed(orgId, meetingId, new Date());
  const after = await repo.getMeetingById(orgId, meetingId);
  if (after.ok && after.value.state === "ready") await requestAutoNotes(env, { orgId, meetingId, run: true });
}
