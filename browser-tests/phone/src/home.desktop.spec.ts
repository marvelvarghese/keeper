import { expect, test } from "@playwright/test";
import { LONG, SHORT, SLUG, withFakeApi } from "./fake-api";

test("Home, Meetings and Ask are one row at the top of the menu", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  const menu = page.locator(".app-sidebar");
  const places = menu.getByRole("list", { name: "Places" });
  await expect(places.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  const tops = await places.getByRole("listitem").evaluateAll((items) => items.map((i) => Math.round(i.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  expect(tops).toHaveLength(3);
  const ask = places.getByRole("button", { name: "Ask" });
  await ask.click();
  await expect(page.locator(".app-beside").getByRole("complementary", { name: "Chat" })).toBeVisible();
  await expect(ask).toHaveAttribute("aria-pressed", "true");
  await ask.click();
  await expect(page.locator(".app-beside")).toHaveCount(0);
  await places.getByRole("link", { name: /^Meetings/ }).click();
  await expect(page).toHaveURL(/\/meetings$/);
  await menu.getByRole("link", { name: "All pages" }).click();
  await expect(page).toHaveURL(/\/pages$/);
  await menu.getByRole("button", { name: /^Settings, Ada/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("the box on Home says where a note goes, and asks with the same words", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  const main = page.locator("main");
  const note = main.getByRole("textbox", { name: "Your note" });
  await note.fill("Something for the day");
  await expect(main.getByRole("button", { name: "Goes to a new page" })).toBeVisible();
  await note.fill("Pricing notes: the middle plan");
  await expect(main.getByRole("button", { name: `Goes to ${SHORT.title}` })).toBeVisible();
  await expect(main.getByRole("button", { name: `Add to ${SHORT.title}` })).toBeEnabled();
  await page.screenshot({ path: "pictures/desktop-home-box.png" });
  await main.getByRole("radio", { name: "Ask" }).click();
  const question = main.getByRole("textbox", { name: "Your question" });
  await expect(question).toHaveValue("Pricing notes: the middle plan");
  await expect(question).toBeFocused();
  await question.press("Enter");
  await expect(page.locator(".app-beside").getByRole("complementary", { name: "Chat" })).toBeVisible();
  await expect(main.getByRole("textbox", { name: "Your note" })).toHaveValue("");
});

test("Record now makes a meeting and goes on to record it (KG-34)", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  const main = page.locator("main");
  // Out of the way once there are words.
  await main.getByRole("textbox", { name: "Your note" }).fill("Something");
  await expect(main.getByRole("button", { name: "Record now" })).toHaveCount(0);
  await main.getByRole("textbox", { name: "Your note" }).fill("");
  await main.getByRole("button", { name: "Record now" }).click();
  await expect(page).toHaveURL(/\/p\/pg_[0-9a-f]{32}$/);
  // The first time, what to know before the microphone opens; some browsers have none to open.
  await expect(page.getByRole("dialog", { name: "Before you record" }).or(page.getByText("This browser can't record audio."))).toBeVisible();
});

test("the favorites are first on Home, under the box (KL-7)", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  const favorites = page.locator("main").getByRole("region", { name: "Favorites" });
  const first = favorites.getByRole("link", { name: LONG.title });
  await expect(first).toBeVisible();
  const box = (await page.locator("main").getByRole("textbox", { name: "Your note" }).boundingBox())!;
  const today = (await page.locator("main").getByRole("heading", { name: "Today", exact: true }).boundingBox())!;
  const own = (await first.boundingBox())!;
  expect(own.y).toBeGreaterThan(box.y + box.height);
  expect(own.y + own.height).toBeLessThan(today.y);
  await page.screenshot({ path: "pictures/desktop-home-favorites.png" });
  await first.click();
  await expect(page).toHaveURL(new RegExp(`/p/${LONG.id}$`));
});

test("recent pages are sheets with their first words", async ({ page }) => {
  const { seen } = await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  const sheets = page.locator(".home-sheets .home-sheet");
  await expect(sheets).toHaveCount(4);
  await expect(sheets.first()).toContainText("Part 1: Who it is for");
  // Shown is not opened: no page is asked for, which would be a visit.
  expect(seen.filter((s) => s.method === "GET" && s.path.endsWith(`/pages/${LONG.id}`))).toHaveLength(0);
  const tops = await sheets.evaluateAll((items) => items.map((i) => Math.round(i.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  await sheets.first().click();
  await expect(page).toHaveURL(new RegExp(`/p/${LONG.id}$`));
});

test("on a page the box waits at the foot and steps away while it is read", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${LONG.id}`);
  const open = page.getByRole("button", { name: "Write or ask" });
  await expect(open).toBeVisible();
  await expect(page.locator('main [data-content-type="heading"]')).toHaveCount(12);
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 600);
  await expect(open).toBeHidden();
  await page.mouse.wheel(0, -200);
  await expect(open).toBeVisible();
  await open.click();
  const note = page.locator(".app-write").getByRole("textbox", { name: "Your note" });
  await expect(note).toBeFocused();
  await note.press("Escape");
  await expect(note).toHaveCount(0);
  await expect(open).toBeFocused();
});
