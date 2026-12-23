// Pictures of what a shared tab or window showed (keeper-capture KY-1, design §1).
//
//   POST   …/meetings/{id}/snapshots?atMs=…&hash=…   keep one, sent as image/webp
//   GET    …/meetings/{id}/snapshots                 in the order they were shown
//   DELETE …/meetings/{id}/snapshots/{snapshotId}    for good, with its file; ?notes=1 when the page shows it
//
// The app decides what is a slide, and never sends a whole screen. Whether one
// may be kept is decided here, on every one: by all that refuses a recording's
// audio (Stop, a participant's stop, the workspace's rules) and by the
// workspace's own switch (KW-4). A picture is a file of the meeting's page,
// with its access; the list of them is read by who reads the transcript.
// Agents cannot call these (agent.ts lists no such route).

import {
  MEETING_ERROR_CODES,
  SNAPSHOT_HASH_PATTERN,
  SNAPSHOT_MAX_AT_MS,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_MAX_SIDE,
  SNAPSHOTS_MAX_PER_MEETING,
  type AddSnapshotResponse,
  type DeleteSnapshotResponse,
  type ListSnapshotsResponse,
  type PublicSnapshot,
} from "@saas/contracts/meetings";
import { FILE_URL_PREFIX, PAGE_ERROR_CODES } from "@saas/contracts/pages";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createSnapshotsRepository, type Snapshot } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { filePublicId, pagePublicId, parseFilePublicId, parseSnapshotPublicId, snapshotPublicId } from "../ids.js";
import { uploadFile } from "../pages-client.js";
import { refusedByRule } from "../rules.js";
import { deleteGoneSnapshots, EXPECTED_WITHIN_MS } from "../snapshots/files.js";
import { readWebp } from "../snapshots/webp.js";
import { mayReadTranscript, turnedOff } from "../workspace-choices.js";
import { accessibleMeeting, readCapped, refusesRecording } from "./audio.js";
import { unavailable, withRepository, type RouteContext } from "./meetings.js";

const AT_RE = /^(0|[1-9][0-9]{0,8})$/;

export function toPublicSnapshot(snapshot: Snapshot): PublicSnapshot {
  return {
    id: snapshotPublicId(snapshot.id),
    url: `${FILE_URL_PREFIX}${filePublicId(snapshot.fileId)}`,
    atMs: snapshot.atMs,
    width: snapshot.width,
    height: snapshot.height,
  };
}

/** `Slide 01-02-03.webp`: when it was shown. */
function fileName(atMs: number): string {
  const s = Math.floor(atMs / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `Slide ${two(Math.floor(s / 3600))}-${two(Math.floor(s / 60) % 60)}-${two(s % 60)}.webp`;
}

function limitReached(requestId: string): Response {
  return errorResponse(MEETING_ERROR_CODES.SNAPSHOT_LIMIT_REACHED, `A meeting keeps at most ${SNAPSHOTS_MAX_PER_MEETING} pictures`, 409, requestId, { max: SNAPSHOTS_MAX_PER_MEETING });
}

function tooLarge(requestId: string): Response {
  return errorResponse(PAGE_ERROR_CODES.FILE_TOO_LARGE, `A picture can be at most ${SNAPSHOT_MAX_BYTES} bytes`, 413, requestId, { maxBytes: SNAPSHOT_MAX_BYTES });
}

export async function handleAddSnapshot(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor, request } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  // The request's shape first: none of it says anything about the meeting.
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "image/webp") {
    return errorResponse(PAGE_ERROR_CODES.UNSUPPORTED_MEDIA, "Content-Type must be image/webp", 415, requestId, { accepted: ["image/webp"] });
  }
  const query = new URL(request.url).searchParams;
  const shownAt = query.get("atMs") ?? "";
  const atMs = AT_RE.test(shownAt) ? Number(shownAt) : -1;
  const hash = query.get("hash") ?? "";
  if (atMs < 0 || atMs > SNAPSHOT_MAX_AT_MS) return validationError(requestId, { atMs: [`Must be an integer from 0 to ${SNAPSHOT_MAX_AT_MS}`] });
  if (!SNAPSHOT_HASH_PATTERN.test(hash)) return validationError(requestId, { hash: ["Must be 16 to 128 hex digits"] });
  if (Number(request.headers.get("content-length") ?? 0) > SNAPSHOT_MAX_BYTES) return tooLarge(requestId);

  // Then who is asking, and whether it may be kept, before a byte of it is read.
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    const refused = refusesRecording(requestId, meeting) ?? (await refusedByRule(bindings.db, meeting, requestId));
    if (refused) return refused;
    const snapshots = createSnapshotsRepository(createSqlExecutor(bindings.db));
    const [prefs, count] = await Promise.all([repo.getWorkspacePrefs(orgId), snapshots.count(orgId, meetingId)]);
    if (!prefs.ok || !count.ok) return unavailable(requestId);
    if (!prefs.value.snapshots) return turnedOff(requestId, "snapshots");
    if (count.value >= SNAPSHOTS_MAX_PER_MEETING) return limitReached(requestId);

    const body = await readCapped(request, SNAPSHOT_MAX_BYTES);
    if (body === "too_large") return tooLarge(requestId);
    const size = body === "unreadable" ? null : readWebp(body);
    if (body === "unreadable" || !size) return validationError(requestId, { body: ["Must be a still WebP picture"] });
    if (size.width > SNAPSHOT_MAX_SIDE || size.height > SNAPSHOT_MAX_SIDE) return validationError(requestId, { body: [`Must be at most ${SNAPSHOT_MAX_SIDE} pixels on each side`] });

    // Sent before, and its answer lost: the same picture.
    const known = await snapshots.list(orgId, meetingId);
    if (!known.ok) return unavailable(requestId);
    const same = known.value.find((s) => s.atMs === atMs && s.hash === hash);
    if (same) return successResponse({ snapshot: toPublicSnapshot(same) } satisfies AddSnapshotResponse, requestId, 200);

    // Its row first, to go by itself: from here on nothing that fails leaves a picture nobody knows of.
    const snapshot: Snapshot = { id: crypto.randomUUID(), orgId, meetingId, fileId: crypto.randomUUID(), atMs, hash, ...size, actor: actor.subjectId, createdAt: new Date() };
    const expected = await snapshots.expect(snapshot, new Date(Date.now() + EXPECTED_WITHIN_MS));
    if (!expected.ok) return unavailable(requestId);
    const file = await uploadFile(bindings.pages, ctx.orgPublicId, pagePublicId(meeting.pageId), actor, requestId, { id: filePublicId(snapshot.fileId), bytes: body, mime: "image/webp", name: fileName(atMs) });
    // Asked again with the write: it may have been stopped, or switched off, while the picture came in.
    const kept = file.ok && file.value.id === filePublicId(snapshot.fileId) ? await snapshots.keep(snapshot, SNAPSHOTS_MAX_PER_MEETING, new Date()) : null;
    if (kept?.ok && kept.value) return successResponse({ snapshot: toPublicSnapshot(snapshot) } satisfies AddSnapshotResponse, requestId, 201);
    const at = new Date();
    // No answer: the file may be made yet, so its row stays until its time is up.
    if (!file.ok && file.status === null) return unavailable(requestId);
    await snapshots.drop(snapshot.id, at);
    // An older pages-worker chose an id of its own: that file is to go too.
    const other = file.ok ? parseFilePublicId(file.value.id) : null;
    if (other && other !== snapshot.fileId) await snapshots.expect({ ...snapshot, id: crypto.randomUUID(), fileId: other }, at);
    await deleteGoneSnapshots(ctx.env, snapshots, requestId, at, { orgId, meetingId, by: actor.subjectId });
    if (!file.ok) return file.status === 404 ? notFoundResponse(requestId) : file.status === 409 ? errorResponse(PAGE_ERROR_CODES.PAGE_IN_TRASH, "The meeting's page is in the trash", 409, requestId) : unavailable(requestId);
    if (!kept?.ok) return unavailable(requestId);
    const now = await repo.getMeetingById(orgId, meetingId);
    const over = now.ok ? refusesRecording(requestId, now.value) : null;
    if (over) return over;
    const chosen = await repo.getWorkspacePrefs(orgId);
    return chosen.ok && !chosen.value.snapshots ? turnedOff(requestId, "snapshots") : limitReached(requestId);
  });
}

export async function handleListSnapshots(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId, meetingId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "read");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    if (!mayReadTranscript(meeting, actor.subjectId)) return turnedOff(requestId, "transcriptSharing");
    const snapshots = createSnapshotsRepository(createSqlExecutor(bindings.db));
    const [listed, shown] = await Promise.all([snapshots.list(orgId, meetingId), snapshots.shown(orgId, meetingId)]);
    if (!listed.ok || !shown.ok) return unavailable(requestId);
    return successResponse({ snapshots: listed.value.map((s) => ({ ...toPublicSnapshot(s), ...(shown.value.has(s.id) ? { inNotes: true } : {}) })) } satisfies ListSnapshotsResponse, requestId);
  });
}

export async function handleDeleteSnapshot(ctx: RouteContext, meetingId: Uuid, rawId: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const id = parseSnapshotPublicId(rawId);
  if (!id || !(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    if (!mayReadTranscript(meeting, actor.subjectId)) return turnedOff(requestId, "transcriptSharing");
    const snapshots = createSnapshotsRepository(createSqlExecutor(bindings.db));
    // KY-2: one the notes show goes from there too, and only when that was asked for.
    const shown = await snapshots.shown(orgId, meetingId);
    if (!shown.ok) return unavailable(requestId);
    if (shown.value.has(id) && new URL(ctx.request.url).searchParams.get("notes") !== "1") {
      return errorResponse(MEETING_ERROR_CODES.SNAPSHOT_IN_NOTES, "This picture is in the meeting's notes: send notes=1 to delete it there too", 409, requestId);
    }
    const removed = await snapshots.remove(orgId, meetingId, id, new Date());
    if (!removed.ok) return unavailable(requestId);
    if (!removed.value) return notFoundResponse(requestId);
    await deleteGoneSnapshots(ctx.env, snapshots, requestId, new Date(), { orgId, meetingId, by: actor.subjectId });
    return successResponse({ deleted: true } satisfies DeleteSnapshotResponse, requestId);
  });
}
