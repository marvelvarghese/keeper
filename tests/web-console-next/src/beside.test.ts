import {
  backBeside,
  besideAfterMove,
  besideFromSearch,
  besideStep,
  clampPart,
  goBeside,
  menuCanStay,
  menuIsAway,
  openBeside,
  pageTarget,
  parsePart,
  partLimits,
  searchWithBeside,
  usualPart,
  type Beside,
} from "@web-console-next/lib/beside";

const id = (n: number) => `pg_${String(n).padStart(32, "0")}`;
const ORIGIN = "https://keeper.example";
const SLUG = "field-notes";
const at = (n: number, hash = "") => ({ pageId: id(n), hash });
const page = (n: number, ...trail: number[]): Beside => ({ kind: "page", at: at(n), trail: trail.map((t) => at(t)) });

describe("what is in the second card (KL-1)", () => {
  it("is a page, which has a way back once it was left for another", () => {
    const first = openBeside(null, id(2), "", id(1));
    expect(first).toEqual(page(2));
    const second = goBeside(first, id(3), "#block-a");
    expect(second).toEqual({ kind: "page", at: at(3, "#block-a"), trail: [at(2)] });
    expect(backBeside(second)).toEqual(page(2));
    expect(backBeside(page(2))).toEqual(page(2));
  });

  it("is never the page already on the main card", () => {
    expect(openBeside(null, id(1), "", id(1))).toBeNull();
    expect(openBeside(page(2), id(1), "", id(1))).toEqual(page(2));
    expect(besideAfterMove(page(2), id(2))).toBeNull();
    expect(besideAfterMove(page(3, 2, 4), id(2))).toEqual(page(3, 4));
  });

  it("stays when the main card goes elsewhere", () => {
    const cur = page(2, 3);
    expect(besideAfterMove(cur, id(5))).toBe(cur);
    expect(besideAfterMove(cur, null)).toBe(cur);
    const ask: Beside = { kind: "ask" };
    expect(besideAfterMove(ask, id(5))).toBe(ask);
  });

  it("another place on the same page is the same step, and asked for again each time", () => {
    const cur = page(2);
    const there = goBeside(cur, id(2), "#t=00:41");
    expect(there).toEqual({ kind: "page", at: at(2, "#t=00:41"), trail: [] });
    const again = goBeside(there, id(2), "#t=00:41");
    expect(again?.kind === "page" && there?.kind === "page" && again.at !== there.at).toBe(true);
  });
});

describe("the second card in the address", () => {
  it("keeps every other value", () => {
    expect(searchWithBeside("?settings=account", page(2))).toBe(`?settings=account&beside=${id(2)}`);
    expect(searchWithBeside(`?beside=${id(2)}&settings=account`, null)).toBe("?settings=account");
    expect(searchWithBeside(`?beside=${id(2)}`, { kind: "ask" })).toBe("");
  });

  it("opens only a page's id, and not the page it is beside", () => {
    expect(besideFromSearch(`?beside=${id(2)}`, id(1))).toEqual(page(2));
    expect(besideFromSearch(`?beside=${id(1)}`, id(1))).toBeNull();
    expect(besideFromSearch("?beside=//elsewhere.example", id(1))).toBeNull();
    expect(besideFromSearch("", id(1))).toBeNull();
  });
});

describe("where a link leads", () => {
  it("knows a page of this workspace, whole or as a path", () => {
    expect(pageTarget(`/w/${SLUG}/p/${id(2)}#block-a`, ORIGIN, SLUG)).toEqual(at(2, "#block-a"));
    expect(pageTarget(`${ORIGIN}/w/${SLUG}/p/${id(2)}`, ORIGIN, SLUG)).toEqual(at(2));
  });

  it("and leaves every other address alone", () => {
    for (const href of [`/w/other/p/${id(2)}`, `https://elsewhere.example/w/${SLUG}/p/${id(2)}`, `/w/${SLUG}/meetings`, `/w/${SLUG}/p/nothing`, "mailto:a@b.example", "", "#t=00:41"]) {
      expect(pageTarget(href, ORIGIN, SLUG)).toBeNull();
    }
  });

  it("in the second card, Home closes it and another screen is the main card's", () => {
    expect(besideStep(`/w/${SLUG}/p/${id(2)}`, ORIGIN, SLUG)).toEqual(at(2));
    expect(besideStep(`/w/${SLUG}/home`, ORIGIN, SLUG)).toBe("close");
    expect(besideStep(`/w/${SLUG}/meetings`, ORIGIN, SLUG)).toBe("main");
  });
});

describe("how wide the cards are", () => {
  it("keeps 340 for the second and 360 for the first", () => {
    const room = 1000;
    expect(clampPart(0.05, room) * room).toBeCloseTo(340);
    expect((1 - clampPart(0.95, room)) * room).toBeCloseTo(360 + 8);
    expect(clampPart(0.42, room)).toBe(0.42);
  });

  it("gives the second card its least where there is no room for both", () => {
    const { min, max } = partLimits(600);
    expect(max).toBe(min);
  });

  it("remembers a part and nothing else", () => {
    expect(parsePart("0.5321")).toBe(0.5321);
    for (const bad of [null, "", "wide", "0", "1", "-3"]) expect(parsePart(bad)).toBeNull();
    expect([usualPart(1440), usualPart(1000)]).toEqual([0.42, 0.46]);
  });
});

describe("the side menu with two cards", () => {
  it("stays from 1240px, and steps aside for the second card under it", () => {
    expect(menuIsAway(1240, true, false)).toBe(false);
    expect(menuIsAway(1239, true, false)).toBe(true);
    expect(menuIsAway(1000, false, false)).toBe(false);
    expect(menuIsAway(899, false, false)).toBe(true);
    expect(menuIsAway(1600, false, true)).toBe(true);
  });

  it("put away in a wide window, it can come back to stay", () => {
    expect(menuCanStay(1600, true)).toBe(true);
    expect(menuCanStay(1100, true)).toBe(false);
    expect(menuCanStay(820, false)).toBe(false);
  });
});
