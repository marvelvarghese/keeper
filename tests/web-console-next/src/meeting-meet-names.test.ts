import { MEET_NAMES_ANSWER, MEET_NAMES_ASK, type MeetNames } from "@saas/contracts/meetings-names";
import { MeetNamesReader, meetNamesLine, type MeetNamesStatus } from "@web-console-next/lib/meetings/meet-names";

// KV-9: asking the browser extension who Google Meet shows speaking.

/** Timers that move when told to. */
let clock = 0;
let timers = new Map<number, { at: number; every: number | null; run: () => void }>();
let ids = 0;
const later = (run: () => void, ms: number, every: number | null) => (timers.set(++ids, { at: clock + ms, every, run }), ids);
function advance(ms: number): void {
  const until = clock + ms;
  for (;;) {
    const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    const [id, timer] = due;
    clock = timer.at;
    if (timer.every === null) timers.delete(id);
    else timer.at += timer.every;
    timer.run();
  }
  clock = until;
}

/** A page whose messages come back to it, with an extension that may answer. */
function page(answer: () => MeetNames | null) {
  const listeners = new Set<(e: MessageEvent) => void>();
  const say = (data: unknown, over: Record<string, unknown> = {}) => listeners.forEach((f) => f({ data, origin: "https://app.test", source: win, ...over } as unknown as MessageEvent));
  const asked: unknown[] = [];
  const win = {
    location: { origin: "https://app.test" },
    addEventListener: (_: string, f: (e: MessageEvent) => void) => void listeners.add(f),
    removeEventListener: (_: string, f: (e: MessageEvent) => void) => void listeners.delete(f),
    setInterval: (f: () => void, ms: number) => later(f, ms, ms),
    clearInterval: (id: number) => void timers.delete(id),
    setTimeout: (f: () => void, ms: number) => later(f, ms, null),
    postMessage: (data: { type: string }) => {
      asked.push(data);
      const said = data.type === MEET_NAMES_ASK ? answer() : null;
      if (said) say({ type: MEET_NAMES_ANSWER, answer: said });
    },
  };
  return { win: win as unknown as Window, say, asked, listeners };
}

let statuses: Array<MeetNamesStatus | null>;
beforeEach(() => {
  timers = new Map();
  statuses = [];
});
const reader = (win: Window, heard = () => true) => new MeetNamesReader(win, (s) => statuses.push(s), heard);

it("asks once a second, joins what goes on, and gives each chunk what came", async () => {
  let t = 1_000;
  const { win, asked, listeners } = page(() => ({ state: "meet", spoken: [{ name: "Priya", fromMs: t, toMs: (t += 1_000) }] }));
  const names = reader(win);
  names.start();
  advance(2_000);
  expect(asked).toHaveLength(3);
  expect(names.take(2_500)).toEqual({ names: [{ name: "Priya", fromMs: -1_500, toMs: 1_500 }] });
  expect(names.take(2_500)).toEqual({});
  await names.finish();
  expect(names.take(4_000)).toEqual({ names: [{ name: "Priya", fromMs: 0, toMs: 1_000 }] });
  expect(statuses.at(-1)).toBeNull();
  advance(5_000);
  expect([asked.length, listeners.size]).toEqual([4, 0]);
});

it("without the extension there is nothing, and Stop does not wait long", async () => {
  const { win } = page(() => null);
  const names = reader(win);
  names.start();
  const done = names.finish();
  advance(400);
  await done;
  expect([names.take(0), statuses]).toEqual([{}, [null]]);
});

it("says so when a call is heard and nobody is named, and stops saying so when someone is", () => {
  let spoken: MeetNames["spoken"] = [];
  const { win } = page(() => ({ state: "meet", spoken }));
  let heard = false;
  const names = reader(win, () => heard);
  names.start();
  advance(60_000);
  expect(statuses.at(-1)).toBe("meet");
  heard = true;
  advance(30_000);
  expect(meetNamesLine(statuses.at(-1)!)).toMatch(/stopped coming/);
  spoken = [{ name: "Priya", fromMs: 0, toMs: 1 }];
  advance(1_000);
  expect(statuses.at(-1)).toBe("meet");
  names.stop();
});

it("says so when the call or the extension goes away", () => {
  let said: MeetNames | null = { state: "none", spoken: [] };
  const { win } = page(() => said);
  const names = reader(win);
  names.start();
  expect(meetNamesLine(statuses.at(-1)!)).toBeNull();
  said = { state: "meet", spoken: [] };
  advance(1_000);
  said = { state: "none", spoken: [] };
  advance(1_000);
  expect(statuses.at(-1)).toBe("lost");
  said = { state: "meet", spoken: [] };
  advance(1_000);
  said = null;
  advance(4_000);
  expect(statuses.at(-1)).toBe("meet");
  advance(3_000);
  expect(statuses.at(-1)).toBe("lost");
  names.stop();
});

it("listens to its own page only, and to nothing that is not an answer", () => {
  const { win, say } = page(() => null);
  const names = reader(win);
  names.start();
  const answer = { state: "meet", spoken: [{ name: "Eve", fromMs: 0, toMs: 9 }] };
  say({ type: MEET_NAMES_ANSWER, answer }, { origin: "https://evil.test" });
  say({ type: MEET_NAMES_ANSWER, answer }, { source: {} });
  for (const bad of [null, 5, { type: MEET_NAMES_ANSWER }, { type: MEET_NAMES_ANSWER, answer: { state: "x", spoken: [] } }, { type: MEET_NAMES_ANSWER, answer: { state: "meet", spoken: [{ name: 5 }] } }]) say(bad);
  expect([names.take(0), statuses]).toEqual([{}, []]);
  names.stop();
});
