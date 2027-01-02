import { expect, test } from "@playwright/test";
import { SLUG, withFakeApi } from "./fake-api";

// KE-9 on a phone: tomorrow's meeting is a card, with what was left open under it.
test("tomorrow's meeting and what was left open fit the phone", async ({ page }) => {
  await withFakeApi(page, { before: true });
  await page.goto(`/w/${SLUG}/home`);
  const main = page.locator("main");
  const before = main.getByRole("region", { name: "Before the meeting" });
  await expect(before).toContainText("Send Vijay the price list");
  await expect(main.getByRole("button", { name: /10:00.*Vijay and Ada.*Tomorrow, Vijay/ })).toBeVisible();
  const width = page.viewportSize()!.width;
  const box = (await before.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await before.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `pictures/before-${test.info().project.name}.png` });
});
