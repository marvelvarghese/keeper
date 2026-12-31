import type { Page } from "@playwright/test";

/**
 * A finger on the glass, from one point to another. In Chromium it is a real
 * touch, so the browser decides itself what is a scroll; WebKit has no way in
 * for one, so there the pointer events are made and only the app's own part
 * runs. `hold` leaves the finger down and returns what lifts it.
 */
export async function drag(page: Page, from: [number, number], to: [number, number], opts: { ms?: number; hold?: boolean } = {}): Promise<() => Promise<void>> {
  const steps = 12;
  const pause = (opts.ms ?? 240) / steps;
  const along = Array.from({ length: steps }, (_, i): [number, number] => [from[0] + ((to[0] - from[0]) * (i + 1)) / steps, from[1] + ((to[1] - from[1]) * (i + 1)) / steps]);
  if (page.context().browser()?.browserType().name() === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    const send = (type: "touchStart" | "touchMove" | "touchEnd", at?: [number, number]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
    await send("touchStart", from);
    for (const point of along) {
      await page.waitForTimeout(pause);
      await send("touchMove", point);
    }
    const lift = async () => {
      await send("touchEnd");
      await cdp.detach();
    };
    if (!opts.hold) await lift();
    return lift;
  }
  const fire = (type: string, at: [number, number]) =>
    page.evaluate(
      ([type, x, y]) => {
        const w = window as unknown as { __held?: Element | null };
        if (type === "pointerdown") w.__held = document.elementFromPoint(x as number, y as number);
        w.__held?.dispatchEvent(new PointerEvent(type as string, { pointerId: 7, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, composed: true, clientX: x as number, clientY: y as number, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
      },
      [type, at[0], at[1]] as const,
    );
  await fire("pointerdown", from);
  for (const point of along) {
    await page.waitForTimeout(pause);
    await fire("pointermove", point);
  }
  const lift = () => fire("pointerup", to);
  if (!opts.hold) await lift();
  return lift;
}
