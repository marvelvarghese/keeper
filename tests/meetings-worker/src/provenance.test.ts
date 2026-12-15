import { greyBlocks, linkTimestamps } from "@meetings-worker/enhance/provenance";
import { buildSystemPrompt } from "@meetings-worker/llm/prompt";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { createWorld, uuidOf, type World } from "./harness.js";

// KG-26: each line Enhance writes says when in the meeting it came from, and
// is drawn grey.

describe("linkTimestamps", () => {
  it("links each time the meeting reached, and drops one past its last line", () => {
    const md = "- Ship the beta on Friday [00:41]\n- Ask legal [01:05]\n- Invented [59:00]";
    expect(linkTimestamps(md, 65_000)).toBe(
      "- Ship the beta on Friday [00:41](#t=00:41)\n- Ask legal [01:05](#t=01:05)\n- Invented",
    );
  });

  it("leaves links, images and a meeting without a transcript alone", () => {
    expect(linkTimestamps("See [the doc](https://x.dev) ![a](b.png)", 10_000)).toBe("See [the doc](https://x.dev) ![a](b.png)");
    expect(linkTimestamps("- From the notes [00:10]", null)).toBe("- From the notes");
    expect(linkTimestamps("- Long meeting [112:03]", 6_800_000)).toBe("- Long meeting [112:03](#t=112:03)");
  });
});

describe("greyBlocks", () => {
  it("greys every block but headings, all the way down, keeping other props", () => {
    const out = greyBlocks([
      { type: "heading", props: { level: 2 }, content: "Decisions" },
      { type: "bulletListItem", props: { textAlignment: "left" }, content: "A", children: [{ type: "paragraph", content: "B" }] },
    ] as never);
    expect(out[0]!.props).toEqual({ level: 2 });
    expect(out[1]!.props).toEqual({ textAlignment: "left", textColor: "gray" });
    expect((out[1]!.children as Array<{ props: unknown }>)[0]!.props).toEqual({ textColor: "gray" });
  });
});

describe("the prompt asks for the times", () => {
  it("tells the model to cite the transcript line's time and never invent one", () => {
    const rules = buildSystemPrompt();
    expect(rules).toContain("end it with that line's time exactly as the transcript gives it");
    expect(rules).toContain("never make one up");
  });
});

describe("Enhance writes grey, linked lines", () => {
  let world: World;
  beforeEach(() => {
    world = createWorld();
  });
  afterEach(() => world.close());

  it("draws the written blocks grey and keeps the member's own as they were", async () => {
    const res = await world.call("POST", "/meetings", { body: { title: "Sync" } });
    const meeting = res.body.data.meeting as PublicMeeting;
    world.pages.blocks.set(meeting.pageId, [{ id: "own", type: "paragraph", props: {}, content: [{ type: "text", text: "Mine", styles: {} }] }]);
    world.database.db
      .prepare("INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) SELECT id, 0, org_id, 41000, 42000, 'Ana', 'Ship it Friday.' FROM kg_meetings WHERE id = ?")
      .run(uuidOf(meeting.id));
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(meeting.id));
    const enhanced = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} });
    expect(enhanced.status).toBe(200);
    const blocks = world.pages.blocks.get(meeting.pageId) ?? [];
    expect(blocks[0]!.props).toEqual({});
    const written = blocks.slice(1).filter((b) => b.type !== "heading");
    expect(written.length).toBeGreaterThan(0);
    for (const block of written) expect((block.props as { textColor?: string }).textColor).toBe("gray");
  });
});
