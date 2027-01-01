import { expect, test, type Page } from "@playwright/test";
import { PAGES, SLUG, withFakeApi } from "./fake-api";
import { drag } from "./finger";

const picture = (page: Page, name: string) => page.screenshot({ path: `pictures/${test.info().project.name}-${name}.png` });
const link = (page: Page, title: string) => page.locator("main").getByRole("link", { name: title });
const middle = async (page: Page, title: string): Promise<[number, number]> => {
  const box = (await link(page, title).boundingBox())!;
  return [box.x + box.width * 0.75, box.y + box.height / 2];
};

async function openPages(page: Page) {
  const api = await withFakeApi(page);
  await page.goto(`/w/${SLUG}/pages`);
  await expect(link(page, "Office move")).toBeVisible();
  // Its last rows begin under the foot: read down to them, as a person would.
  await page.locator("main").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await page.waitForTimeout(500);
  return api;
}

test("All pages is a list by day, in the width of the phone", async ({ page }) => {
  await openPages(page);
  await expect(page.locator("main table")).toHaveCount(0);
  await expect(page.locator("main").getByRole("heading", { name: "Earlier" })).toBeVisible();
  await expect(page.locator("main li")).toHaveCount(PAGES.length);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  for (const row of await page.locator("main li").all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  await picture(page, "list");
});

test("a slide to the left shows two buttons; Trash has Undo", async ({ page }) => {
  const { seen } = await openPages(page);
  const [x, y] = await middle(page, "Office move");
  await drag(page, [x, y], [x - 170, y + 3]);
  const trash = page.getByRole("button", { name: "Move Office move to the trash" });
  await expect.poll(async () => (await link(page, "Office move").boundingBox())!.x).toBeLessThan(-120);
  await picture(page, "list-slid");
  // The page did not open, and the menu did not come.
  await expect(page).toHaveURL(/\/pages$/);
  await expect(page.locator(".app-sidebar")).toBeHidden();
  await trash.click();
  await expect(link(page, "Office move")).toHaveCount(0);
  await expect.poll(() => seen.filter((s) => s.method !== "GET" && s.path.includes(PAGES[6]!.id)).length).toBe(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(link(page, "Office move")).toBeVisible();
});

test("one row at a time, and a tap elsewhere closes it", async ({ page }) => {
  await openPages(page);
  const x = async (title: string) => Math.round((await link(page, title).boundingBox())!.x);
  let [px, py] = await middle(page, "Office move");
  await drag(page, [px, py], [px - 170, py]);
  await expect.poll(() => x("Office move")).toBeLessThan(-120);
  [px, py] = await middle(page, "Roadmap for spring");
  await drag(page, [px, py], [px - 170, py]);
  await expect.poll(() => x("Roadmap for spring")).toBeLessThan(-120);
  await expect.poll(() => x("Office move")).toBe(20);
  await page.locator("main").getByRole("heading", { name: "Earlier" }).click();
  await expect.poll(() => x("Roadmap for spring")).toBe(20);
});

test("Favorite from a row", async ({ page }) => {
  const { seen } = await openPages(page);
  const [x, y] = await middle(page, "Interview guide");
  await drag(page, [x, y], [x - 170, y]);
  await page.getByRole("button", { name: "Add Interview guide to favorites" }).click();
  await expect(page.getByRole("button", { name: "Remove Interview guide from favorites" })).toHaveCount(1);
  await expect.poll(() => seen.some((s) => s.method === "PUT" && s.path.endsWith(`/favorites/${PAGES[4]!.id}`))).toBe(true);
});

test("a slide to the right on a row opens the side menu", async ({ page }) => {
  await openPages(page);
  const [, y] = await middle(page, "Office move");
  await drag(page, [90, y], [300, y + 4]);
  await expect(page.locator(".app-sidebar")).toBeVisible();
});

test("several at once, with Select", async ({ page }) => {
  await openPages(page);
  await page.getByRole("button", { name: "Sort and more" }).click();
  await page.getByRole("menuitem", { name: "Select pages" }).click();
  await page.getByRole("checkbox", { name: "Select Office move" }).check();
  await page.getByRole("checkbox", { name: "Select Interview guide" }).check();
  await expect(page.getByText("2 pages selected")).toBeVisible();
  await picture(page, "list-select");
  await page.getByRole("toolbar", { name: "Selected pages" }).getByRole("button", { name: "Move to trash" }).click();
  await expect(page.locator("main li")).toHaveCount(PAGES.length - 2);
  await expect(page.locator("main").getByRole("checkbox")).toHaveCount(0);
});
