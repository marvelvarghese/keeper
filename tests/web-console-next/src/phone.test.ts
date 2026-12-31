import { buildSidebarNav } from "@web-console-next/lib/nav";
import { AT_THE_FOOT, PLACES, awayAfter, footOf, placeOf, placePath, placeUnder, slideFrom } from "@web-console-next/lib/phone/places";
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

  it("leaves the side menu what is not at the foot", () => {
    const { top, bottom } = buildSidebarNav("acme", { canInvite: true });
    expect([...top, ...bottom].filter((i) => !AT_THE_FOOT.has(i.id)).map((i) => i.label)).toEqual(["Search", "Inbox", "Settings", "Invite members"]);
  });
});
