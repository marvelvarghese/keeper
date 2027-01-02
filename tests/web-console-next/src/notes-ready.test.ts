import type { PublicInboxItem } from "@saas/contracts/pages";
import { notesReady } from "@/lib/notes-ready";

const item = (id: string, pageId: string, more: Partial<PublicInboxItem> = {}): PublicInboxItem => ({
  id, kind: "notes", pageId, pageTitle: "Pricing", pageIcon: null, blockId: "", commentId: null, actor: "usr_a", actorType: "user", snippet: "", createdAt: "2027-01-02T10:00:00.000Z", readAt: null, archivedAt: null, ...more,
});

// KG-34: the line at the foot of the screen when notes wrote themselves.
describe("notesReady", () => {
  it("says what came since the last look, once, and nothing at the first", () => {
    const items = [item("inb_1", "pg_1"), item("inb_2", "pg_2")];
    expect(notesReady(null, items, null).say).toEqual([]);
    expect(notesReady(new Set(["inb_1"]), items, null).say.map((i) => i.id)).toEqual(["inb_2"]);
    expect(notesReady(new Set(["inb_1", "inb_2"]), items, null).say).toEqual([]);
  });
  it("reads them without a word on the meeting's own page", () => {
    const { say, seen } = notesReady(new Set(), [item("inb_1", "pg_1")], "pg_1");
    expect(say).toEqual([]);
    expect(seen.map((i) => i.id)).toEqual(["inb_1"]);
  });
  it("leaves every other kind, and what was read, alone", () => {
    const items = [item("inb_1", "pg_1", { kind: "mention" }), item("inb_2", "pg_1", { readAt: "2027-01-02T10:01:00.000Z" })];
    expect(notesReady(new Set(), items, null)).toEqual({ say: [], seen: [] });
    expect(notesReady(new Set(), items, "pg_1")).toEqual({ say: [], seen: [] });
  });
});
