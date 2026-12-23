// KY-1: which moments of a shared tab are slides, what is said of it, and how they go up.
import { readFileSync } from "node:fs";
import { slideRefusal, SlideQueue, type Slide } from "@/lib/meetings/slide-queue";
import { fitWithin, hashOf, maySample, SlideWatcher, slidesLine, surfaceOf, THUMB_HEIGHT, THUMB_WIDTH, toGrey, withSlides } from "@/lib/meetings/slides";
import { noticeText } from "@/lib/meetings/notice";

/** A white picture with dark rows of text at these places, drawn small and grey. */
function page(lines: readonly number[], paint?: (grey: Uint8Array) => void): Uint8Array {
  const grey = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT).fill(250);
  for (const line of lines) for (let x = 8; x < 70; x += 1) for (const y of [line, line + 1]) grey[y * THUMB_WIDTH + x] = x % 5 === 0 ? 250 : 90;
  paint?.(grey);
  return grey;
}
const slide = (n: number) => page([4, 14 + (n % 5) * 2, 24 + (n % 7) * 2, 40 + (n % 3) * 3]);
let noise = 7;
const random = () => (noise = (noise * 16807) % 2147483647) / 2147483647;
/** Faces in the right quarter, never the same twice. */
const faces = (grey: Uint8Array) => {
  for (let y = 0; y < THUMB_HEIGHT; y += 1) for (let x = 74; x < THUMB_WIDTH; x += 1) grey[y * THUMB_WIDTH + x] = Math.floor(random() * 256);
};

/** The moments kept of these samples, one every 5 seconds. */
function kept(samples: readonly Uint8Array[]): number[] {
  const watcher = new SlideWatcher();
  return samples.map((grey, i) => watcher.sample(grey, i * 5000)).filter((at): at is number => at !== null);
}
const times = (n: number, make: (i: number) => Uint8Array) => Array.from({ length: n }, (_, i) => make(i));

describe("which moments are slides", () => {
  it("keeps each once it has stood 5 seconds, at the moment it came", () => {
    expect(kept([slide(1), slide(1), slide(1), slide(2), slide(2), slide(2), slide(3), slide(4), slide(4)])).toEqual([0, 15000, 35000]);
  });

  it("keeps a talk of twenty slides, of 10 to 60 seconds each, as twenty", () => {
    const talk = times(20, (n) => slide(n)).flatMap((s, n) => times(2 + ((n * 7) % 11), () => s));
    expect(kept(talk)).toHaveLength(20);
  });

  it("does so beside faces that never keep still, once it knows them", () => {
    const talk = Array.from({ length: 20 }, (_, n) => n).flatMap((n) => times(5, () => page([4, 14 + (n % 5) * 2, 24 + (n % 7) * 2, 40 + (n % 3) * 3], faces)));
    expect(kept(talk).length).toBeGreaterThanOrEqual(18);
    expect(kept(talk).length).toBeLessThanOrEqual(25);
  });

  it("keeps nothing of a film, a gallery of faces, scrolling, or an empty window", () => {
    expect(kept(times(40, () => page([], (grey) => grey.forEach((_, i) => (grey[i] = Math.floor(random() * 256))))))).toEqual([]);
    expect(kept(times(20, (i) => page([(i * 7) % 50, (i * 11) % 50])))).toEqual([]);
    expect(kept(times(10, () => new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT)))).toEqual([]);
  });

  it("a pointer, a caret or one line more is no other slide", () => {
    const pointer = (i: number) => page([4, 20], (grey) => (grey[(10 + i) * THUMB_WIDTH + 40] = 0));
    expect(kept(times(20, pointer))).toEqual([0]);
    expect(kept([page([4]), page([4]), page([4], (g) => g.fill(90, 20 * THUMB_WIDTH, 20 * THUMB_WIDTH + 60)), page([4], (g) => g.fill(90, 20 * THUMB_WIDTH, 20 * THUMB_WIDTH + 60))])).toEqual([0]);
  });

  it("one built up slowly is of the moment it became another", () => {
    // A tenth of a line every sample: still from one to the next, and at last another.
    const typed = times(30, (i) => page([4], (g) => g.fill(90, 20 * THUMB_WIDTH, 20 * THUMB_WIDTH + i * 8)));
    const [first, second] = kept(typed);
    expect(first).toBe(0);
    expect(second).toBeGreaterThan(50_000);
  });
});

/** The table the desktop app's rules are tested on too (keeper-snap, src/rules.rs). */
it("decides as the desktop app does", () => {
  const cases = JSON.parse(readFileSync(new URL("../../../apps/desktop/slide-cases.json", import.meta.url), "utf8")) as Array<{ name: string; samples: Array<{ grey: number; boxes: number[][]; hash: string; kept: number | null }> }>;
  for (const { name, samples } of cases) {
    const watcher = new SlideWatcher();
    samples.forEach((look, i) => {
      const grey = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT).fill(look.grey);
      for (const [x, y, w, h, v] of look.boxes as Array<[number, number, number, number, number]>) for (let row = y; row < y + h; row += 1) grey.fill(v, row * THUMB_WIDTH + x, row * THUMB_WIDTH + x + w);
      expect([name, i, hashOf(grey), watcher.sample(grey, i * 5_000)]).toEqual([name, i, look.hash, look.kept]);
    });
  }
});

describe("the small picture", () => {
  it("greys, and a hash that is the same for the same picture", () => {
    expect([...toGrey(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]))]).toEqual([255, 0, 76]);
    expect(hashOf(slide(1))).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOf(slide(1))).toBe(hashOf(slide(1)));
    expect(hashOf(slide(1))).not.toBe(hashOf(slide(2)));
  });

  it("is kept no larger than asked, and never made larger", () => {
    expect(fitWithin(3840, 2160, 1920)).toEqual({ width: 1920, height: 1080 });
    expect(fitWithin(1000, 4000, 1920)).toEqual({ width: 480, height: 1920 });
    expect(fitWithin(800, 600, 1920)).toEqual({ width: 800, height: 600 });
  });
});

describe("what may be looked at", () => {
  it("is a tab or a window: not a screen, nor what the browser does not name", () => {
    expect([{ displaySurface: "browser" }, { displaySurface: "window" }, { displaySurface: "monitor" }, { displaySurface: "application" }, {}, undefined].map((s) => maySample(surfaceOf(s)))).toEqual([true, true, false, false, false, false]);
  });

  it("is said, with how many are kept", () => {
    expect(slidesLine({ kind: "off" })).toBeNull();
    expect(slidesLine({ kind: "on", kept: 0 })).toBe("Keeping slides");
    expect(slidesLine({ kind: "on", kept: 1 })).toBe("Keeping slides, 1 so far");
    expect(slidesLine({ kind: "none", why: "screen", kept: 0 })).toContain("whole screen");
    expect(slidesLine({ kind: "none", why: "turned_off", kept: 3 })).toBe("Slides are off for this meeting. 3 slides kept.");
  });

  it("the notice for the others says so, in their language, ours and theirs", () => {
    const words = { workspace: null, own: null, languages: ["de"], app: "Keeper", link: "https://x/r/1" };
    expect(noticeText(words)).not.toContain("Folien");
    expect(noticeText({ ...words, slides: true })).toMatch(/Folien werden gespeichert\. Ansehen oder stoppen: https:\/\/x\/r\/1$/);
    expect(noticeText({ ...words, languages: ["en"], own: "I record.", slides: true })).toBe("I record. Pictures of the slides shown are kept too. https://x/r/1");
    expect(noticeText({ ...words, languages: ["en"], own: "See {link} please.", slides: true })).toBe("See https://x/r/1 please. Pictures of the slides shown are kept too.");
  });
});

describe("beside the transcript", () => {
  const segment = (seq: number, startMs: number) => ({ seq, startMs, endMs: startMs + 1000, speaker: null, text: "…", source: "batch" as const });
  const shown = (atMs: number) => ({ id: `snp_${atMs}`, url: "", atMs, width: 1, height: 1 });
  const order = (hasMore: boolean) =>
    withSlides([segment(1, 0), segment(2, 10_000)], [shown(0), shown(5000), shown(60_000)], hasMore).map((r) => (r.kind === "slide" ? r.slide.atMs : `s${r.segment.seq}`));
  it("each slide comes before what was said once it was shown; the last wait for the rest of the text", () => {
    expect(order(false)).toEqual([0, "s1", 5000, "s2", 60_000]);
    expect(order(true)).toEqual([0, "s1", 5000, "s2"]);
  });
});

describe("the way up", () => {
  const picture = (atMs: number): Slide => ({ picture: new Blob(["x"]), atMs, hash: "aa" });
  function queue(answers: Array<unknown>, ready = () => true) {
    const sent: number[] = [];
    const heard: unknown[] = [];
    const q = new SlideQueue(
      (s) => {
        const answer = answers.shift();
        if (answer) return Promise.reject(Object.assign(new Error("no"), answer));
        sent.push(s.atMs);
        return Promise.resolve();
      },
      { kept: (n) => heard.push(n), refused: (why) => heard.push(why) },
      ready,
    );
    return { q, sent, heard };
  }

  it("goes in order, and one the network lost goes again with the next", async () => {
    const { q, sent, heard } = queue([null, { status: 0 }]);
    q.add(picture(1));
    await q.flush();
    q.add(picture(2));
    await q.flush();
    // The first try failed and stopped; asked again it goes.
    await q.flush();
    q.add(picture(3));
    expect(await q.finish(1000)).toBe(0);
    expect(sent).toEqual([1, 2, 3]);
    expect(heard).toEqual([1, 2, 3]);
  });

  it("ends at a workspace's no, a full meeting or a stopped one, and drops one that is no good", async () => {
    for (const [err, why] of [
      [{ status: 403, code: "turned_off_by_workspace" }, "workspace"],
      [{ status: 409, code: "snapshot_limit_reached" }, "full"],
      [{ status: 409, code: "recording_stopped" }, "over"],
      [{ status: 404, code: "not_found" }, "over"],
    ] as const) {
      const { q, sent, heard } = queue([err]);
      q.add(picture(1));
      q.add(picture(2));
      await q.flush();
      q.add(picture(3));
      expect([sent, heard, q.size]).toEqual([[], [why], 0]);
    }
    const { q, sent } = queue([{ status: 422 }]);
    q.add(picture(1));
    q.add(picture(2));
    await q.flush();
    expect(sent).toEqual([2]);
    expect(["retry", "retry", "retry"]).toEqual([slideRefusal(new TypeError("fetch")), slideRefusal({ status: 503 }), slideRefusal({ status: 401 })]);
  });

  it("says when the meeting has all it keeps", async () => {
    const { q, sent, heard } = queue([]);
    for (let i = 0; i < 101; i += 1) {
      q.add(picture(i));
      await q.flush();
    }
    expect(sent).toHaveLength(100);
    expect(heard.slice(-2)).toEqual([100, "full"]);
  });

  it("holds no more than a meeting keeps", () => {
    const { q } = queue([], () => false);
    for (let i = 0; i < 130; i += 1) q.add(picture(i));
    expect(q.size).toBe(100);
    q.dispose();
  });

  it("waits while it is not worth trying, and says what did not make it", async () => {
    let online = false;
    const { q, sent } = queue([], () => online);
    q.add(picture(1));
    await q.flush();
    expect(sent).toEqual([]);
    online = true;
    await q.flush();
    expect(sent).toEqual([1]);
    online = false;
    q.add(picture(2));
    expect(await q.finish(10)).toBe(1);
    q.add(picture(3));
    expect(q.size).toBe(0);
  });
});
