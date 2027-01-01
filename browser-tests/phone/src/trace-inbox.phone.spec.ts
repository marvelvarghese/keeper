import { expect, test } from "@playwright/test";
import { SLUG, withFakeApi } from "./fake-api";

// TEMPORARY: what the Inbox does from the press until it stands.
for (const n of [1, 2, 3, 4, 5, 6])
  test(`trace the inbox ${n}`, async ({ page }) => {
    await withFakeApi(page, { calendar: true, inbox: true });
    await page.goto(`/w/${SLUG}/home`);
    await expect(page.locator("main h1").first()).toBeVisible();
    await page.getByRole("button", { name: "Open sidebar" }).click();
    await page.evaluate(() => {
      const t0 = performance.now();
      const log: string[] = [];
      (window as unknown as { log: string[] }).log = log;
      let last: Element | null = null;
      let count = 0;
      const frame = () => {
        const el = document.querySelector(".screen-over");
        if (el !== last) log.push(`${Math.round(performance.now() - t0)} ${el ? `in ${++count}` : "out"}`);
        last = el;
        if (el) log.push(`${Math.round(performance.now() - t0)}:${Math.round(el.getBoundingClientRect().left)}/${el.getAnimations().map((a) => `${a.playState[0]}${Math.round(Number(a.currentTime))}`).join(",")}`);
        if (performance.now() - t0 < 2500) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.locator(".app-sidebar").getByRole("button", { name: "Inbox" }).click();
    await expect(page.getByRole("dialog", { name: "Inbox" }).getByText("Linh Tran mentioned you in Pricing notes")).toBeVisible();
    const after = await page.getByRole("dialog", { name: "Inbox" }).evaluate(async (el) => {
      const now = () => `${Math.round(el.getBoundingClientRect().left)}/${document.getAnimations().length}`;
      const out = [now()];
      await Promise.all(el.getAnimations().map((a) => a.finished));
      out.push(`finished ${now()}`);
      await new Promise((r) => requestAnimationFrame(r));
      out.push(`frame ${now()}`);
      return out.join(" ");
    });
    await page.waitForTimeout(2600);
    console.log("TRACE", test.info().project.name, n, after, "|", await page.evaluate(() => (window as unknown as { log: string[] }).log.join(" ")));
  });
