import { expect, test } from "@playwright/test";
import { LONG, SLUG, withFakeApi } from "./fake-api";

test("a mouse over the lines shows the names, and a click goes there", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${LONG.id}`);
  const lines = page.locator(".heading-rail-lines");
  const names = page.locator(".heading-rail-names");
  await expect(lines.locator("i")).toHaveCount(12);
  await lines.hover();
  await expect(names).toHaveCSS("opacity", "1");
  await page.waitForTimeout(300);
  await page.screenshot({ path: "pictures/desktop-headings.png" });
  await names.getByRole("button", { name: /^Part 5:/ }).click();
  const heading = page.locator('main [data-content-type="heading"]', { hasText: "Part 5:" });
  await expect.poll(() => heading.evaluate((el) => Math.abs(el.getBoundingClientRect().top - el.closest("main")!.getBoundingClientRect().top - 20))).toBeLessThanOrEqual(1);
  await page.mouse.move(400, 400);
  await expect(names).toHaveCSS("opacity", "0");
});

test("with the keyboard it is one stop, then the arrows", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${LONG.id}`);
  const names = page.locator(".heading-rail-names");
  await expect(names.getByRole("button")).toHaveCount(12);
  await expect(names.locator('[tabindex="0"]')).toHaveCount(1);
  await names.locator('[tabindex="0"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(names).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(names.locator("[aria-current]")).toHaveText(/^Part 3:/);
});
