// KY-4: voice typing in a page: what is asked of the desktop app, when, and
// what the member sees.

import { Dictation, dictationText, DICTATION_MAX_MS, DICTATION_NOTE_MS, HoldKeys, isDictationChord, joined, type DictationState } from "@web-console-next/lib/dictation";

function setUp(answers: Partial<Record<string, () => unknown>> = {}) {
  const calls: Array<[string, unknown]> = [];
  const timers: Array<{ run: () => void; ms: number; live: boolean }> = [];
  const states: DictationState[] = [];
  const inserted: string[] = [];
  answers = { dictation_start: () => 7, ...answers };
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
    const [, args] = s.calls[1]! as [string, { number: number; language: string; terms: string[] }];
    expect([s.calls.map(([c]) => c), args.number, args.language, args.terms.length]).toEqual([["dictation_start", "dictation_stop"], 7, "es", 200]);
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
    const open = later<number>();
    const s = setUp({ dictation_start: () => open.promise, dictation_stop: () => ({ text: "Hi", cut: false }) });
    const started = s.dictation.start();
    await s.dictation.stop();
    expect(s.calls).toHaveLength(1);
    open.done(3);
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
    expect(s.calls.at(-1)).toEqual(["dictation_cancel", { number: 7 }]);
    expect(s.seen().at(-1)).toBe("idle");
  });

  it("while the microphone opens, lets go of that one once it is open, and of no other", async () => {
    const open = later<number>();
    const s = setUp({ dictation_start: () => open.promise });
    const started = s.dictation.start();
    s.dictation.close();
    open.done(3);
    await started;
    expect(s.calls).toEqual([["dictation_start", undefined], ["dictation_cancel", { number: 3 }]]);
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

  it("ended by the desktop app, it says so, and blames a meeting only when there is one", async () => {
    for (const [code, seen] of [["not-running", "ended"], ["recording", "recording"]] as const) {
      const s = setUp({ dictation_stop: refuse(code) });
      await s.dictation.start();
      await s.dictation.stop();
      expect(s.seen().at(-1)).toBe(seen);
    }
  });
});

it("joins what stands around it with a space where two words would touch", () => {
  for (const before of ["", "Hello ", "(", "“", "one\n"]) expect(joined(before, "Then")).toBe("Then");
  for (const before of ["Hello", "Hello.", "5"]) expect(joined(before, "then")).toBe(" then");
  expect(joined("beta ", "Hello.", "two")).toBe("Hello. ");
  for (const after of ["", " two", ".", ")", "\n"]) expect(joined("", "Hello", after)).toBe("Hello");
  expect(joined("東京", "に行く", "人")).toBe("に行く");
});

describe("holding Ctrl+Shift+Space", () => {
  const key = (more: object = {}) => ({ key: " ", code: "Space", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, repeat: false, ...more });
  const hold = () => {
    const did: string[] = [];
    return { did, keys: new HoldKeys({ start: () => did.push("start"), stop: () => did.push("stop") }) };
  };

  it("is those keys and no others, and only where the cursor is", () => {
    expect(isDictationChord(key())).toBe(true);
    for (const not of [{ ctrlKey: false }, { shiftKey: false }, { altKey: true }, { metaKey: true }, { code: "KeyK" }]) expect(isDictationChord(key(not))).toBe(false);
    const { did, keys } = hold();
    expect(keys.down(key(), false)).toBe(false);
    expect(keys.down(key({ ctrlKey: false, shiftKey: false }), true)).toBe(false);
    expect(did).toEqual([]);
  });

  it("starts once, however long it is held, and ends with the first key let go", () => {
    for (const first of ["Control", "Shift", " "]) {
      const { did, keys } = hold();
      expect(keys.down(key(), true)).toBe(true);
      expect(keys.down(key({ repeat: true }), true)).toBe(true);
      keys.up({ key: first, code: first === " " ? "Space" : first });
      keys.up({ key: "Alt", code: "AltLeft" });
      expect(did).toEqual(["start", "stop"]);
    }
  });

  it("writes no space while Space is still down after another key was let go", () => {
    const { did, keys } = hold();
    keys.down(key(), true);
    keys.up({ key: "Control", code: "ControlLeft" });
    expect(keys.down(key({ ctrlKey: false, repeat: true }), true)).toBe(true);
    keys.up({ key: " ", code: "Space" });
    expect(keys.down(key({ ctrlKey: false, shiftKey: false }), true)).toBe(false);
    expect(did).toEqual(["start", "stop"]);
  });

  it("ends when another window takes the keys, and does nothing after Escape", () => {
    const { did, keys } = hold();
    keys.down(key(), true);
    keys.lost();
    keys.down(key(), true);
    keys.dropped();
    keys.up({ key: " ", code: "Space" });
    expect(did).toEqual(["start", "stop", "start"]);
  });
});
