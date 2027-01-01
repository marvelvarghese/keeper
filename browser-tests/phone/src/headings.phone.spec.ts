import { expect, test, type Page } from "@playwright/test";
import { LONG, SHORT, SLUG, withFakeApi } from "./fake-api";
import { drag } from "./finger";

const rail = (page: Page) => page.getByRole("navigation", { name: "Headings on this page" });
const lines = (page: Page) => page.locator(".heading-rail-lines");
const names = (page: Page) => page.locator(".heading-rail-names");
const top = (page: Page) => page.locator("main").evaluate((el) => el.scrollTop);
const picture = (page: Page, name: string) => page.screenshot({ path: `pictures/${test.info().project.name}-${name}.png` });

/** How far the heading `text` is under the header, which lies over the page's top. */
const under = (page: Page, text: string) =>
  page.locator('main [data-content-type="heading"]', { hasText: text }).evaluate((el) => {
    const main = el.closest("main")!;
    return el.getBoundingClientRect().top - main.getBoundingClientRect().top - parseFloat(getComputedStyle(main).scrollPaddingTop);
  });

async function openLong(page: Page) {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${LONG.id}`);
  await expect(lines(page).locator("i")).toHaveCount(12);
}

test("a long page has a line for each heading, a short one none", async ({ page }) => {
  await openLong(page);
  await expect(lines(page).locator("i[data-read]")).toHaveCount(1);
  await expect(names(page)).toHaveCSS("opacity", "0");
  // At the right edge, in the page's middle, and clear of the foot.
  const box = (await lines(page).boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x + box.width).toBeCloseTo(width, 0);
  expect(Math.abs(box.y + box.height / 2 - height / 2)).toBeLessThan(60);
  await picture(page, "headings");
  await page.goto(`/w/${SLUG}/p/${SHORT.id}`);
  await expect(page.locator("main").getByText("Three plans")).toBeVisible();
  await expect(rail(page)).toHaveCount(0);
});

test("a thumb along the lines shows the names and moves the page", async ({ page }) => {
  await openLong(page);
  const box = (await lines(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const each = (box.height - 20) / 12;
  const lift = await drag(page, [x, box.y + 10 + each / 2], [x, box.y + 10 + each * 6.5], { hold: true, ms: 700 });
  await expect(names(page)).toHaveCSS("opacity", "1");
  await expect.poll(() => under(page, "Part 7:")).toBeLessThan(40);
  await page.waitForTimeout(400);
  await picture(page, "headings-held");
  // Every name is on the screen, whole at its left end.
  const list = (await names(page).boundingBox())!;
  expect(list.x).toBeGreaterThanOrEqual(8);
  expect(list.x + list.width).toBeLessThanOrEqual(box.x + 2);
  await lift();
  await expect(names(page)).toHaveCSS("opacity", "0");
  expect(Math.abs((await under(page, "Part 7:")) - 20)).toBeLessThan(4);
  await expect(names(page).locator("[aria-current]")).toHaveText(/^Part 7:/);
  // The page itself did not go aside, and scrolling is the reader's again.
  await expect(page.locator(".app-sidebar")).toBeHidden();
  const before = await top(page);
  await page.locator("main").evaluate((el) => el.scrollBy(0, -900));
  await expect.poll(() => top(page)).toBeLessThan(before - 500);
  await expect(names(page).locator("[aria-current]")).not.toHaveText(/^Part 7:/);
});

test("the last heading is marked though it cannot reach the top", async ({ page }) => {
  await openLong(page);
  const box = (await lines(page).boundingBox())!;
  await drag(page, [box.x + 13, box.y + 40], [box.x + 13, box.y + box.height - 12], { ms: 500 });
  await page.waitForTimeout(700);
  await expect(names(page).locator("[aria-current]")).toHaveText(/^Part 12:/);
});

test("the editor's document is not touched by a jump", async ({ page }) => {
  const { seen } = await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${LONG.id}`);
  await expect(lines(page).locator("i")).toHaveCount(12);
  const box = (await lines(page).boundingBox())!;
  await drag(page, [box.x + 13, box.y + 20], [box.x + 13, box.y + 120], { ms: 400 });
  await page.waitForTimeout(2500);
  expect(seen.filter((s) => s.method !== "GET" && s.path.endsWith("/doc"))).toEqual([]);
});
