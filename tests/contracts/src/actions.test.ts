import {
  ACTIONS_MAX,
  ACTIONS_MAX_BYTES,
  INSERT_BLOCKS_MAX,
  parseActions,
  resolveActionValues,
  safeActionUrl,
  serializeActions,
  type Action,
} from "@saas/contracts/actions";

const DB = "pg_0123456789abcdef0123456789abcdef";
const PROP = "prop_0123456789abcdef0123456789abcdef";

describe("@saas/contracts/actions (KB-6)", () => {
  it("parses the four actions and serializes them back", () => {
    const actions: Action[] = [
      { type: "insert_blocks", blocks: [{ type: "checkListItem", content: "Do it" }], where: "below" },
      { type: "add_row", databaseId: DB, values: { title: "@today", [PROP]: "@me" }, open: true },
      { type: "set_values", values: { [PROP]: ["@me", "usr_1"] } },
      { type: "open_url", url: "https://example.com/" },
    ];
    expect(parseActions(serializeActions(actions))).toEqual({ ok: true, actions });
    expect(parseActions("")).toEqual({ ok: true, actions: [] });
  });

  it.each([
    [[{ type: "open_url", url: "javascript:alert(1)" }], /https/],
    [[{ type: "open_url", url: "http://example.com" }], /https/],
    [[{ type: "open_url", url: "https://user:pw@example.com" }], /https/],
    [[{ type: "run_script" }], /unknown action/],
    [[{ type: "add_row", databaseId: "nope" }], /databaseId/],
    [[{ type: "add_row", databaseId: DB, values: { "__proto__x": 1 } }], /not a property id/],
    [[{ type: "add_row", databaseId: DB, values: { [PROP]: { evil: true } } }], /not a property value/],
    [[{ type: "set_values" }], /values/],
    [[{ type: "insert_blocks", blocks: [] }], /insert 1/],
    [[{ type: "insert_blocks", blocks: [{ type: "button" }] }], /cannot insert a button/],
    [[{ type: "insert_blocks", blocks: [{ type: "syncedBlock" }] }], /cannot insert a syncedBlock/],
    [[{ type: "insert_blocks", blocks: Array.from({ length: INSERT_BLOCKS_MAX + 1 }, () => ({ type: "paragraph" })) }], /insert 1/],
    [Array.from({ length: ACTIONS_MAX + 1 }, () => ({ type: "open_url", url: "https://a.test" })), /at most/],
    [{ not: "a list" }, /list/],
  ])("refuses %j", (raw, message) => {
    const parsed = parseActions(JSON.stringify(raw));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(message);
  });

  it("refuses more than 8 KB, bad JSON and a non-string", () => {
    expect(parseActions("x".repeat(ACTIONS_MAX_BYTES + 1)).ok).toBe(false);
    expect(parseActions("{").ok).toBe(false);
    expect(parseActions(42).ok).toBe(false);
  });

  it("fills in @today, @now and @me for the clicker", () => {
    const now = new Date(2026, 11, 22, 15, 4, 5);
    expect(
      resolveActionValues({ title: "@today", [PROP]: "@me", d: "@today", t: "@now", people: ["@me", "usr_2", "@me"], n: 3 }, { now, userId: "usr_1" }),
    ).toEqual({
      title: "2026-12-22",
      [PROP]: ["usr_1"],
      d: { start: "2026-12-22" },
      t: { start: now.toISOString(), time: true },
      people: ["usr_1", "usr_2"],
      n: 3,
    });
  });

  it("opens only https links", () => {
    expect(safeActionUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeActionUrl("data:text/html,x")).toBeNull();
    expect(safeActionUrl("//example.com")).toBeNull();
  });
});
