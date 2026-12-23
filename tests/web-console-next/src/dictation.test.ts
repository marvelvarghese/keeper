// KY-4: voice typing in a page: what is asked of the desktop app, when, and
// what the member sees.

import { Dictation, dictationText, DICTATION_MAX_MS, DICTATION_NOTE_MS, endsDictationChord, isDictationChord, joined, type DictationState } from "@web-console-next/lib/dictation";

function setUp(answers: Partial<Record<string, () => unknown>> = {}) {
  const calls: Array<[string, unknown]> = [];
  const timers: Array<{ run: () => void; ms: number; live: boolean }> = [];
  const states: DictationState[] = [];
  const inserted: string[] = [];
  const dictation = new Dictation({
    bridge: {
      invoke: async <T,>(cmd: string, args?: Record<string, unknown>) => {
        calls.push([cmd, args]);
        return (await answers[cmd]?.()) as T;
      },
    },
    hints: () => ({ language: "es", terms: Array.from({ length: 300 }, (_, i) => `Term ${i}`) }),
    insert: (text) => inserted.push(text),
    onState: (state) => states.push(state),
    timer: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return () => (timer.live = false);
    },
  });
  const fire = (ms: number) => timers.filter((t) => t.live && t.ms === ms).forEach((t) => t.run());
  return { dictation, calls, states, inserted, fire, seen: () => states.map((s) => (s.is === "problem" ? s.problem : s.is)) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const refuse = (code: string) => () => Promise.reject(code);
function later<T>() {
  let done!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (done = resolve));
  return { promise, done };
}

describe("speaking", () => {
  it("listens, works, and writes, with the member's language and 200 names at most", async () => {
    const s = setUp({ dictation_stop: () => ({ text: "Hello there.", cut: false }) });
    await s.dictation.start();
    await s.dictation.stop();
    expect(s.seen()).toEqual(["opening", "listening", "working", "idle"]);
    expect(s.inserted).toEqual(["Hello there."]);
    const [, args] = s.calls[1]! as [string, { language: string; terms: string[] }];
    expect([s.calls.map(([c]) => c), args.language, args.terms.length]).toEqual([["dictation_start", "dictation_stop"], "es", 200]);
  });

  it("says when nothing was heard, for a while, and writes nothing", async () => {
    const s = setUp({ dictation_stop: () => ({ text: "", cut: false }) });
    await s.dictation.start();
    await s.dictation.stop();
    expect(s.seen().at(-1)).toBe("nothing");
    expect(s.inserted).toEqual([]);
    s.fire(DICTATION_NOTE_MS);
    expect(s.seen().at(-1)).toBe("idle");
  });

  it("let go of before the microphone is open, it stops as soon as it is", async () => {
    const open = later<void>();
    const s = setUp({ dictation_start: () => open.promise, dictation_stop: () => ({ text: "Hi", cut: false }) });
    const started = s.dictation.start();
    await s.dictation.stop();
    expect(s.calls).toHaveLength(1);
    open.done();
    await started;
    expect(s.inserted).toEqual(["Hi"]);
  });

  it("stops by itself after two minutes", async () => {
    const s = setUp({ dictation_stop: () => ({ text: "Long", cut: true }) });
    await s.dictation.start();
    s.fire(DICTATION_MAX_MS);
    await settle();
    expect(s.inserted).toEqual(["Long"]);
  });

  it("a second press while it runs starts nothing", async () => {
    const s = setUp();
    await s.dictation.start();
    await s.dictation.start();
    expect(s.calls).toHaveLength(1);
  });
});

describe("cancelling", () => {
  it("drops what was heard, also when the answer was on its way", async () => {
    const answer = later<{ text: string }>();
    const s = setUp({ dictation_stop: () => answer.promise });
    await s.dictation.start();
    const stopped = s.dictation.stop();
    s.dictation.cancel();
    answer.done({ text: "Secret" });
    await stopped;
    expect(s.inserted).toEqual([]);
    expect(s.calls.at(-1)![0]).toBe("dictation_cancel");
    expect(s.seen().at(-1)).toBe("idle");
  });

  it("while the microphone opens, lets go of it once it is open", async () => {
    const open = later<void>();
    const s = setUp({ dictation_start: () => open.promise });
    const started = s.dictation.start();
    s.dictation.close();
    open.done();
    await started;
    expect(s.calls.map(([c]) => c)).toEqual(["dictation_start", "dictation_cancel", "dictation_cancel"]);
    expect(s.seen()).toEqual(["opening", "idle"]);
  });
});

describe("what goes wrong", () => {
  it.each([
    ["recording", /recording a meeting/],
    ["no-model", /needs the speech model/],
    ["busy", /Still writing/],
    ["no-microphone", /Allow Memorize/],
    ["something else", /Try again/],
  ])("%s", async (code, words) => {
    const s = setUp({ dictation_start: refuse(code) });
    await s.dictation.start();
    expect(dictationText(s.states.at(-1)!)).toMatch(words);
    expect(s.dictation.active).toBe(false);
  });

  it("a meeting that began to record took the microphone", async () => {
    const s = setUp({ dictation_stop: refuse("not-running") });
    await s.dictation.start();
    await s.dictation.stop();
    expect(s.seen().at(-1)).toBe("recording");
  });
});

it("joins the text before it with a space where one is needed", () => {
  for (const before of ["", "Hello ", "(", "“", "one\n"]) expect(joined(before, "Then")).toBe("Then");
  for (const before of ["Hello", "Hello.", "5"]) expect(joined(before, "then")).toBe(" then");
});

it("is held with Ctrl+Shift+Space, and ends with any of them", () => {
  const key = (more: object) => ({ key: " ", code: "Space", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, ...more });
  expect(isDictationChord(key({}))).toBe(true);
  for (const not of [{ ctrlKey: false }, { shiftKey: false }, { altKey: true }, { metaKey: true }, { code: "KeyK" }]) expect(isDictationChord(key(not))).toBe(false);
  expect(["Control", "Shift", "a"].map((k) => endsDictationChord({ key: k, code: "" }))).toEqual([true, true, false]);
});
