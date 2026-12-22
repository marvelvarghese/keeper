// KC-5: the history panel's grouping and naming (lib/history.ts).

import type { PublicPageVersion } from "@saas/contracts/pages";
import { dayLabel, groupVersions, whoWrote, type Names } from "@/lib/history";

const names: Names = {
  people: new Map([["usr_ada", "Ada Lovelace"]]),
  agents: new Map([["agc_1", "Claude"]]),
};

function v(id: string, createdAt: string, extra: Partial<PublicPageVersion> = {}): PublicPageVersion {
  return { id, actor: "usr_ada", actorType: "user", reason: "autosave", via: null, createdAt, ...extra };
}

describe("groupVersions", () => {
  const now = new Date(2026, 11, 22, 15, 0);
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).toISOString();

  test("groups newest first by the viewer's day: Today, Yesterday, then a date", () => {
    const days = groupVersions(
      [v("ver_1", at(22, 14)), v("ver_2", at(22, 9)), v("ver_3", at(21, 18)), v("ver_4", at(18, 10))],
      names,
      now,
    );
    expect(days.map((d) => d.label.startsWith("Today") || d.label.startsWith("Yesterday") ? d.label : "date")).toEqual([
      "Today",
      "Yesterday",
      "date",
    ]);
    expect(days[0]!.lines.map((l) => l.id)).toEqual(["ver_1", "ver_2"]);
    expect(days[2]!.lines.map((l) => l.id)).toEqual(["ver_4"]);
  });

  test("names people and agents, and marks restores and Enhance", () => {
    const [day] = groupVersions(
      [
        v("ver_1", at(22, 14), { actor: "agc_1", actorType: "agent", reason: "agent" }),
        v("ver_2", at(22, 13), { reason: "restore" }),
        v("ver_3", at(22, 12), { via: "meetings-worker", reason: "agent" }),
      ],
      names,
      now,
    );
    expect(day!.lines.map((l) => [l.who, l.agent, l.note])).toEqual([
      ["Claude", true, null],
      ["Ada Lovelace", false, "Restored"],
      ["Ada Lovelace", false, "Enhance"],
    ]);
  });
});

describe("whoWrote", () => {
  test("falls back for someone no longer known", () => {
    expect(whoWrote({ actor: "usr_gone", actorType: "user" }, names)).toEqual({ who: "A former member", agent: false });
    expect(whoWrote({ actor: "agc_gone", actorType: "agent" }, names)).toEqual({ who: "An agent", agent: true });
    expect(whoWrote({ actor: "sp_x", actorType: "service" }, names)).toEqual({ who: "Keeper", agent: false });
  });
});

describe("dayLabel", () => {
  test("adds the year only for another year", () => {
    const now = new Date(2026, 11, 22);
    expect(dayLabel(new Date(2026, 11, 22, 1), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 11, 21, 23), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2025, 0, 5), now)).toMatch(/2025/);
    expect(dayLabel(new Date(2026, 0, 5), now)).not.toMatch(/2026/);
  });
});

// KC-13: a checkpoint kept with Cmd-S reads "Saved".
test("a saved checkpoint is marked Saved", () => {
  const days = groupVersions([v("ver_s", "2026-12-22T10:00:00Z", { reason: "manual" })], names, new Date("2026-12-22T12:00:00Z"));
  expect(days[0]!.lines[0]!.note).toBe("Saved");
});
