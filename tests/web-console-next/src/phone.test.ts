import { readFileSync } from "node:fs";
import { buildSidebarNav } from "@web-console-next/lib/nav";
import { headingRead, headingsShown, lineAt, lineHeight } from "@web-console-next/lib/phone/headings";
import { byEdited, rowAt, rowStaysOpen, ROW_ACTIONS } from "@web-console-next/lib/phone/row";
import { platformBootScript } from "@web-console-next/lib/phone/platform";
import { stackAfter, type Way } from "@web-console-next/lib/phone/stack";
import { PLACES, awayAfter, footOf, placeOf, placePath, placeUnder, slideFrom } from "@web-console-next/lib/phone/places";
import { axisOf, menuWidth, opensAt, pulledTo, speedOf } from "@web-console-next/lib/phone/pull";
import { MENU_SPRING, atRest, stepSpring, type Motion } from "@web-console-next/lib/phone/spring";

describe("a pull with a finger (KZ-2)", () => {
  it("is neither a pull nor a scroll until it has moved", () => {
    expect(axisOf(5, 3)).toBeNull();
    expect(axisOf(12, 4)).toBe("sideways");
    expect(axisOf(-12, 4)).toBe("sideways");
    expect(axisOf(6, 12)).toBe("along");
    // A slanted one is reading: the page is not taken by accident.
    expect(axisOf(10, 10)).toBe("along");
  });

  it("moves the page at most 82.5% of the screen, and 360px", () => {
    expect(menuWidth(390)).toBe(322);
    expect(menuWidth(320)).toBe(264);
    expect(menuWidth(760)).toBe(360);
  });

  it("never goes past the left edge, and past the menu only with resistance", () => {
    expect(pulledTo(-40, 322)).toBe(0);
    expect(pulledTo(100, 322)).toBe(100);
    expect(pulledTo(362, 322)).toBe(332);
  });

  it("opens past half way or with a flick, whichever way it was", () => {
    expect(opensAt(200, 0, 322)).toBe(true);
    expect(opensAt(120, 0, 322)).toBe(false);
    expect(opensAt(40, 0.6, 322)).toBe(true);
    expect(opensAt(300, -0.6, 322)).toBe(false);
  });

  it("takes the speed of the last moments only", () => {
    const trail = [{ t: 0, x: 0 }, { t: 900, x: 100 }, { t: 950, x: 150 }];
    expect(speedOf(trail, 960)).toBe(1);
    // Held still before letting go: no speed left.
    expect(speedOf(trail, 1200)).toBe(0);
    expect(speedOf([], 0)).toBe(0);
  });
});

describe("the spring", () => {
  const run = (from: Motion, to: number) => {
    let at = from;
    let farthest = at.x;
    for (let i = 0; i < 180 && !atRest(at, to); i++) {
      at = stepSpring(at, to, MENU_SPRING, 1 / 60);
      farthest = Math.max(farthest, at.x);
    }
    return { at, farthest };
  };

  it("comes to rest where it is sent, from anywhere", () => {
    for (const from of [0, 160, 322]) expect(atRest(run({ x: from, v: 0 }, 322).at, 322)).toBe(true);
    expect(atRest(run({ x: 200, v: 0 }, 0).at, 0)).toBe(true);
  });

  it("goes on with the finger's speed, and hardly past the end", () => {
    const slow = stepSpring({ x: 100, v: 0 }, 322, MENU_SPRING, 1 / 60);
    const fast = stepSpring({ x: 100, v: 1200 }, 322, MENU_SPRING, 1 / 60);
    expect(fast.x).toBeGreaterThan(slow.x);
    expect(run({ x: 0, v: 0 }, 322).farthest).toBeLessThan(332);
  });

  it("does not jump after a frame that took a second", () => {
    expect(stepSpring({ x: 0, v: 0 }, 322, MENU_SPRING, 1).x).toBeLessThan(200);
  });
});

describe("Home, Meetings and Ask at the foot", () => {
  it("knows which of the three a screen is", () => {
    expect(placeOf("/w/acme/home", "acme", false)).toBe("home");
    expect(placeOf("/w/acme/meetings", "acme", false)).toBe("meetings");
    expect(placeOf("/w/acme/p/pg_1", "acme", false)).toBeNull();
    expect(placeOf("/w/acme/home", "acme", true)).toBe("ask");
  });

  it("has an address for each but Ask, which opens over the screen", () => {
    expect(PLACES.map((p) => placePath(p.id, "acme"))).toEqual(["/w/acme/home", "/w/acme/meetings", null]);
  });

  it("takes the name under the thumb, the ends reaching past the row", () => {
    expect(placeUnder(20, 14, 360)).toBe("home");
    expect(placeUnder(190, 14, 360)).toBe("meetings");
    expect(placeUnder(300, 14, 360)).toBe("ask");
    expect(placeUnder(-50, 14, 360)).toBe("home");
    expect(placeUnder(900, 14, 360)).toBe("ask");
  });

  it("slides from the side the place is on", () => {
    expect(slideFrom("home", "meetings")).toBe(1);
    expect(slideFrom("ask", "home")).toBe(-1);
    expect(slideFrom(null, "home")).toBe(1);
  });

  it("gives each screen its row, and none to one it does not know", () => {
    expect(footOf("/w/acme/home", "acme")).toBe("home");
    expect(footOf("/w/acme/meetings", "acme")).toBe("meetings");
    expect(footOf("/w/acme/pages", "acme")).toBe("pages");
    expect(footOf("/w/acme/p/pg_1", "acme")).toBe("page");
    expect(footOf("/w/acme", "acme")).toBeNull();
  });

  it("goes while reading down, comes back reading up, and stays near the top", () => {
    expect(awayAfter(false, 100, 160)).toBe(true);
    expect(awayAfter(true, 160, 120)).toBe(false);
    expect(awayAfter(true, 160, 163)).toBe(true);
    expect(awayAfter(true, 60, 10)).toBe(false);
  });

  it("has the places the menu of a wide screen has in its row", () => {
    expect(PLACES.map((p) => p.id)).toEqual(buildSidebarNav("acme").places.map((i) => i.id));
  });
});

describe("the colours in globals.css and the phone's two", () => {
  const css = ["globals", "phone", "phone-screens"].map((name) => readFileSync(new URL(`../../../apps/web-console-next/src/styles/${name}.css`, import.meta.url), "utf8")).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
  // `--background: 255 255 255` goes inside rgb(); `--foreground: #1c1b2e` does not.
  const parts = new Set<string>();
  const whole = new Set<string>();
  for (const [, name, value] of css.matchAll(/(--[a-z-]+):\s*([^;]+);/g)) {
    if (/^\d+ \d+ \d+$/.test(value!.trim())) parts.add(name!);
    else if (/^(#|rgba?\()/.test(value!.trim())) whole.add(name!);
  }

  it("are read as they are written", () => {
    expect(parts.has("--background") && whole.has("--foreground")).toBe(true);
    const inRgb = [...css.matchAll(/rgb\(\s*var\((--[a-z-]+)\)/g)].map((m) => m[1]!);
    expect(inRgb.filter((name) => !parts.has(name))).toEqual([]);
    const bare = [...css.matchAll(/(?<!rgb\(\s*)var\((--[a-z-]+)\)/g)].map((m) => m[1]!);
    expect(bare.filter((name) => parts.has(name))).toEqual([]);
  });
});

describe("the headings at the edge of a page (KZ-3)", () => {
  const page = (levels: number[]) => levels.map((level, i) => ({ level, text: `h${i}` }));

  it("are not there for fewer than three", () => {
    expect(headingsShown(page([1, 2]), 500)).toEqual([]);
    expect(headingsShown(page([1, 2, 3]), 500)).toHaveLength(3);
  });

  it("lose the smallest first when they would lie too close", () => {
    const long = page(Array.from({ length: 60 }, (_, i) => (i % 6 === 0 ? 1 : i % 3 === 0 ? 2 : 3)));
    expect(headingsShown(long, 600)).toHaveLength(60);
    expect(headingsShown(long, 400).every((h) => h.level <= 2)).toBe(true);
    expect(headingsShown(long, 120).every((h) => h.level === 1)).toBe(true);
  });

  it("never lie closer than a thumb can tell apart", () => {
    const flat = page(Array.from({ length: 400 }, () => 2));
    const shown = headingsShown(flat, 400);
    expect(shown.length * 9).toBeLessThanOrEqual(400);
    expect(shown.length).toBeGreaterThan(30);
    expect(lineHeight(3, 400)).toBe(20);
    expect(lineHeight(400, 400)).toBe(9);
  });

  it("take the line under the thumb, and the ends past them", () => {
    expect([90, 100, 119, 121, 159, 400].map((y) => lineAt(y, 100, 60, 3))).toEqual([0, 0, 0, 1, 2, 2]);
    expect(lineAt(10, 0, 0, 3)).toBe(-1);
  });

  it("know the one being read", () => {
    expect(headingRead([300, 600, 900], 120)).toBe(0);
    expect(headingRead([-500, 100, 900], 120)).toBe(1);
    expect(headingRead([], 120)).toBe(-1);
  });
});

describe("a row slid aside (KZ-4)", () => {
  it("goes to the left only, and past its buttons with resistance", () => {
    expect(rowAt(0, 30)).toBe(0);
    expect(rowAt(0, -60)).toBe(-60);
    expect(rowAt(-ROW_ACTIONS, 40)).toBe(40 - ROW_ACTIONS);
    expect(rowAt(0, -ROW_ACTIONS - 40)).toBe(-ROW_ACTIONS - 10);
  });

  it("stays open past half way or with a flick to the left", () => {
    expect(rowStaysOpen(-80, 0)).toBe(true);
    expect(rowStaysOpen(-60, 0)).toBe(false);
    expect(rowStaysOpen(-20, -0.5)).toBe(true);
    expect(rowStaysOpen(-140, 0.5)).toBe(false);
  });

  it("lies under the day of its last edit", () => {
    const now = new Date(2026, 11, 31, 9, 0);
    const row = (day: number, hour: number) => ({ updatedAt: new Date(2026, 11, day, hour).toISOString() });
    const groups = byEdited([row(31, 8), row(31, 0), row(30, 23), row(27, 5), row(25, 0), row(24, 23), row(3, 1)], now);
    expect(groups.map((g) => [g.label, g.rows.length])).toEqual([["Today", 2], ["Yesterday", 1], ["The last 7 days", 2], ["Earlier", 2]]);
    expect(byEdited([], now)).toEqual([]);
  });
});

describe("the way back (KZ-20)", () => {
  const go = (...steps: Array<[string, Way]>) => steps.reduce<readonly string[]>((stack, [path, way]) => stackAfter(stack, path, way), ["/home"]);

  it("is there on what a link opened, and gone on what the menu or a place did", () => {
    expect(go(["/p/1", "link"])).toEqual(["/home", "/p/1"]);
    expect(go(["/p/1", "link"], ["/p/2", "link"])).toHaveLength(3);
    expect(go(["/p/1", "link"], ["/meetings", "root"])).toEqual(["/meetings"]);
    // The one on screen, chosen again in the menu.
    expect(go(["/p/1", "link"], ["/p/1", "root"])).toEqual(["/p/1"]);
  });

  it("goes with the browser's own back", () => {
    expect(go(["/p/1", "link"], ["/home", "history"])).toEqual(["/home"]);
    // Back past the first, or forward: no one knows what is under it.
    expect(go(["/p/1", "root"], ["/home", "history"])).toEqual(["/home"]);
    expect(go(["/home", "link"])).toEqual(["/home"]);
  });
});

describe("which phone it is (KZ-20)", () => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/128.0 Mobile Safari/537.36";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
  it("is on the page before the first paint", () => {
    const run = (userAgent: string) => {
      const set: string[] = [];
      new Function("navigator", "document", platformBootScript)({ userAgent }, { documentElement: { setAttribute: (name: string) => set.push(name) } });
      return set;
    };
    expect(run(ANDROID)).toEqual(["data-android"]);
    expect(run(IPHONE)).toEqual([]);
  });
});
