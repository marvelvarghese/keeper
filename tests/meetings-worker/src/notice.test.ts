// KW-1: the recording notice's settings: a member's own, and the workspace's before it.

import type { GetMeetingPrefsResponse } from "@saas/contracts/meetings";
import { ADMIN, BUILDER, createWorld, OUTSIDER, OWNER, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => world.close());

const set = (body: Record<string, unknown>, actor: Actor = OWNER) => world.call("PATCH", "/meeting-prefs", { body, actor });
const seen = async (actor: Actor = OWNER) => (await world.call("GET", "/meeting-prefs", { actor })).body.data as GetMeetingPrefsResponse;

describe("the notice's settings", () => {
  it("is offered, and required of nobody, until someone says otherwise", async () => {
    expect(await seen()).toMatchObject({
      prefs: { noticeOffer: true, noticeText: null },
      workspace: { noticeRequired: false, noticeText: null, canEdit: true },
    });
  });

  it("are a member's own; a blank text is none", async () => {
    await set({ noticeOffer: false, noticeText: "  I record.\nSee {link}  " }, BUILDER);
    expect((await seen(BUILDER)).prefs).toMatchObject({ noticeOffer: false, noticeText: "I record.\nSee {link}" });
    expect((await seen(OWNER)).prefs).toMatchObject({ noticeOffer: true, noticeText: null });
    // Another setting leaves them alone.
    await set({ dayBrief: false }, BUILDER);
    expect((await seen(BUILDER)).prefs.noticeOffer).toBe(false);
    await set({ noticeText: "   " }, BUILDER);
    expect((await seen(BUILDER)).prefs.noticeText).toBeNull();
  });

  it("the workspace's is an owner's or admin's to change, and everyone's to see", async () => {
    for (const actor of [BUILDER, VIEWER, OUTSIDER]) {
      expect((await set({ workspaceNoticeRequired: true }, actor)).status).toBe(404);
      expect((await set({ workspaceNoticeText: "x", noticeOffer: false }, actor)).status).toBe(404);
    }
    expect((await seen(BUILDER)).prefs.noticeOffer).toBe(true);
    await set({ workspaceNoticeRequired: true }, ADMIN);
    await set({ workspaceNoticeText: "We record." }, ADMIN);
    // One at a time, and retention's row is the same one: none undoes another.
    await set({ workspaceTranscriptDays: 30 }, OWNER);
    expect((await seen(BUILDER)).workspace).toEqual({ transcriptDays: 30, noticeRequired: true, noticeText: "We record.", hasRecordingRules: false, aiNotes: true, aiChat: true, snapshots: true, transcriptSharing: "page", hideNumbers: false, chatDepth: null, canEdit: false });
    await set({ workspaceNoticeText: null, workspaceNoticeRequired: false }, OWNER);
    expect((await seen(BUILDER)).workspace).toEqual({ transcriptDays: 30, noticeRequired: false, noticeText: null, hasRecordingRules: false, aiNotes: true, aiChat: true, snapshots: true, transcriptSharing: "page", hideNumbers: false, chatDepth: null, canEdit: false });
  });

  it("refuses what is not a text or a switch", async () => {
    for (const body of [
      { noticeOffer: "yes" },
      { workspaceNoticeRequired: 1 },
      { noticeText: 7 },
      { noticeText: "a".repeat(1001) },
      { workspaceNoticeText: ["x"] },
    ]) {
      expect((await set(body)).status).toBe(422);
    }
    expect((await set({ noticeText: "a".repeat(1000) })).status).toBe(200);
  });
});
