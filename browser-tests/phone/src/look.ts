import type { Locator } from "@playwright/test";

/** What a browser made of an element: its letters, its size, its corners and its colours. */
export const look = (at: Locator) =>
  at.first().evaluate(async (el) => {
    // A screen slides in: measure it where it stands, not on its way.
    const moving = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.all(moving.map((a) => a.finished.catch(() => undefined)));
    // WebKit says "finished" before it has drawn the last of it.
    for (let i = 0; i < 2; i++) await new Promise((drawn) => requestAnimationFrame(drawn));
    const s = getComputedStyle(el);
    const { width, height, left, right, top } = el.getBoundingClientRect();
    const round = (n: number) => Math.round(n * 10) / 10;
    return {
      font: s.fontFamily.split(",")[0]!.replace(/"/g, ""),
      size: parseFloat(s.fontSize),
      weight: s.fontWeight,
      color: s.color,
      background: s.backgroundColor,
      radius: parseFloat(s.borderTopLeftRadius),
      width: round(width),
      height: round(height),
      left: round(left),
      right: round(window.innerWidth - right),
      top: round(top),
    };
  });

/** The design's colours, as a browser says them. */
export const LIGHT = { background: "rgb(255, 255, 255)", side: "rgb(244, 244, 248)", ink: "rgb(28, 27, 46)", muted: "rgb(92, 90, 114)", selected: "rgb(239, 239, 245)", violet: "rgb(63, 59, 125)" };
export const DARK = { background: "rgb(24, 23, 32)", side: "rgb(30, 29, 40)", ink: "rgb(233, 232, 242)", muted: "rgb(169, 167, 191)", selected: "rgb(43, 42, 55)", violet: "rgb(165, 160, 230)" };
