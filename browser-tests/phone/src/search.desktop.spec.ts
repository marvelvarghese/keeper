import { expect, test } from "@playwright/test";
import { LONG, ROADMAP, SHORT, SLUG, withFakeApi } from "./fake-api";

const MOD = process.platform === "darwin" ? "Meta" : "Control";

test("the page of the chosen result is beside the results, at the words found", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  await page.locator(".app-sidebar").getByRole("button", { name: /^Search/ }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  const field = search.getByPlaceholder("Search Field Notes");
  await field.fill("part 9");
  await expect(search.getByRole("option").first()).toContainText(LONG.title);
  await expect(search.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  const preview = search.locator(".search-preview");
  const match = preview.locator("[data-match]");
  await expect(match).toContainText("Part 9");
  await expect(match).toBeInViewport();
  await expect(match.locator("mark").first()).toHaveText("Part");
  await page.screenshot({ path: "pictures/desktop-search.png" });
  // The last row asks the same words.
  await expect(search.getByRole("option").last()).toHaveText("Ask “part 9”");
  await field.press("Enter");
  await expect(search).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/p/${LONG.id}`));
});

test("Ctrl+Enter opens a result beside the page on screen", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${LONG.id}`);
  await expect(page.locator("main [data-content-type='heading']").first()).toBeVisible();
  await page.locator(".app-sidebar").getByRole("button", { name: /^Search/ }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByPlaceholder("Search Field Notes").fill("roadmap");
  await expect(search.getByRole("option", { name: ROADMAP.title })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press(`${MOD}+Enter`);
  await expect(search).toHaveCount(0);
  await expect(page.locator(".app-beside").getByText(ROADMAP.title).first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/p/${LONG.id}`));
});

test("words that are nowhere can still be asked", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  await page.locator(".app-sidebar").getByRole("button", { name: /^Search/ }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByPlaceholder("Search Field Notes").fill("zebra crossing");
  await search.getByRole("option", { name: "Ask “zebra crossing”" }).click();
  await expect(page.locator(".app-beside").getByRole("complementary", { name: "Chat" })).toBeVisible();
});

test("All pages sorts by any column, opens a page beside it, and moves several at once", async ({ page }) => {
  const { seen } = await withFakeApi(page);
  await page.goto(`/w/${SLUG}/pages`);
  const table = page.locator("main table");
  const titles = () => table.locator("tbody tr a").allInnerTexts();
  await expect(table.locator("tbody tr a").first()).toBeVisible();
  const title = table.getByRole("columnheader", { name: "Title" });
  await title.getByRole("button").click();
  await expect(title).toHaveAttribute("aria-sort", "ascending");
  await title.getByRole("button").click();
  await expect(title).toHaveAttribute("aria-sort", "descending");
  const shown = (await titles()).map((t) => t.replace(/^[^\p{L}]+/u, "").trim());
  expect(shown).toEqual([...shown].sort((a, b) => b.localeCompare(a, undefined, { sensitivity: "base", numeric: true })));
  await expect(page.locator("header").getByRole("button", { name: "Trash" })).toBeVisible();

  const row = table.getByRole("row", { name: new RegExp(SHORT.title) });
  await row.hover();
  await row.getByRole("button", { name: `Open ${SHORT.title} beside` }).click();
  await expect(page.locator(".app-beside").getByText(SHORT.title).first()).toBeVisible();
  await expect(page).toHaveURL(/\/pages/);

  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar", { name: "Selected pages" }).getByRole("button", { name: "Move into a page" }).click();
  const into = page.getByRole("dialog", { name: "Move 1 page into" });
  await into.getByPlaceholder("Find a page").fill("roadmap");
  await into.getByRole("option", { name: ROADMAP.title }).click();
  await expect(page.getByText(`Moved 1 page into ${ROADMAP.title}`, { exact: true })).toBeVisible();
  await expect.poll(() => seen.filter((s) => s.method !== "GET" && s.path.includes(SHORT.id) && JSON.stringify(s.body).includes(ROADMAP.id)).length).toBeGreaterThan(0);
});
