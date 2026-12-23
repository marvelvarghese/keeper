// KY-5: voice typing into other apps: what the page asks, and keeps.

import { dictationElsewhere, saidAsMarkdown } from "@web-console-next/lib/dictation-elsewhere";

const shell = (answer: () => unknown) => {
  const calls: unknown[] = [];
  return { calls, invoke: async <T,>(cmd: string, args?: Record<string, unknown>) => (calls.push([cmd, args]), (await answer()) as T) };
};

it("nothing is offered without a desktop app that can", async () => {
  expect(await dictationElsewhere(null)).toBeNull();
  expect(await dictationElsewhere(shell(() => Promise.reject(new Error("not allowed by ACL"))))).toBeNull();
  expect(await dictationElsewhere(shell(() => ({ offered: false, on: false, permitted: false, taken: false })))).toBeNull();
});

it("looking at it turns nothing on", async () => {
  const s = shell(() => ({ offered: true, on: false, permitted: false, taken: false }));
  expect(await dictationElsewhere(s)).toEqual({ offered: true, on: false, permitted: false, taken: false });
  await dictationElsewhere(s, { language: "es", terms: ["Orunbase"] });
  await dictationElsewhere(s, { on: true });
  expect(s.calls).toEqual([
    ["dictation_elsewhere", { on: null, language: null, terms: null }],
    ["dictation_elsewhere", { on: null, language: "es", terms: ["Orunbase"] }],
    ["dictation_elsewhere", { on: true, language: null, terms: null }],
  ]);
});

it("what was said is kept as those words", () => {
  expect(saidAsMarkdown("  Hello,\n there. ")).toBe("Hello\\, there\\.");
  for (const said of ["# not a heading", "- not a list", "1. not a list", "![x](https://evil.example/p.png)", "`code` *bold* <b>"]) {
    expect(saidAsMarkdown(said).replace(/\\(?=[!-/:-@[-`{-~])/g, "")).toBe(said);
    expect(saidAsMarkdown(said)).not.toMatch(/(^|[^\\])[#*`<[]/);
  }
});
