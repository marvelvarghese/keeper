import { expect, test, type Locator, type Page } from "@playwright/test";
import { CALL, GUIDE, LONG, ROADMAP, SHORT, SLUG, withFakeApi } from "./fake-api";

const path = (id: string) => `/w/${SLUG}/p/${id}`;
const menu = (page: Page) => page.locator(".app-sidebar");
const main = (page: Page) => page.locator(".app-card");
const beside = (page: Page) => page.locator(".app-beside");
const titleIn = (card: Locator) => card.getByRole("textbox", { name: "Page title" });
const inMenu = (page: Page, title: string) => menu(page).getByRole("link", { name: title }).last();
const box = async (of: Locator) => (await of.boundingBox())!;

/** Both cards are still, after the second one came in. */
async function settled(page: Page) {
  await expect.poll(() => beside(page).evaluate((el) => el.getAnimations().length)).toBe(0);
}

/** A page with another beside it. */
async function open(page: Page, id = LONG.id, other = ROADMAP) {
  await page.goto(path(id));
  await expect(titleIn(main(page))).toBeVisible();
  await inMenu(page, other.title).click({ modifiers: ["Control"] });
  await expect(titleIn(beside(page))).toHaveValue(other.title);
  await settled(page);
}

test("a page opens beside another, and a reload brings both back", async ({ page }) => {
  await withFakeApi(page);
  await open(page);
  await expect(titleIn(main(page))).toHaveValue(LONG.title);
  await expect(page).toHaveURL(new RegExp(`/p/${LONG.id}\\?beside=${ROADMAP.id}$`));
  await expect(page).toHaveTitle(new RegExp(`^${LONG.title}`));
  await expect(beside(page).locator(".keeper-editor")).toContainText("Three plans");
  await page.screenshot({ path: "pictures/desktop-beside.png" });
  await page.reload();
  await expect(titleIn(beside(page))).toHaveValue(ROADMAP.title);
  await expect(titleIn(main(page))).toHaveValue(LONG.title);
  await settled(page);
  await beside(page).focus();
  await page.keyboard.press("Escape");
  await expect(beside(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/p/${LONG.id}$`));
});

test("the menu, two cards and the space between them fill the window", async ({ page }) => {
  await withFakeApi(page);
  await open(page);
  const [m, a, b] = [await box(menu(page)), await box(main(page)), await box(beside(page))];
  expect(m.width).toBe(264);
  expect(a.x).toBe(264);
  expect(Math.round(b.x - (a.x + a.width))).toBe(8);
  expect(Math.round(1280 - (b.x + b.width))).toBe(8);
  expect(Math.round((b.width / (1280 - 264 - 8)) * 100)).toBe(42);
  for (const card of [main(page).locator("main"), beside(page).locator("[data-page-scroll]"), beside(page).locator("header").first()]) {
    expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test("the space between is dragged, and the width is remembered", async ({ page }) => {
  await withFakeApi(page);
  await open(page);
  const handle = page.getByRole("separator", { name: "Width of the second card" });
  const before = (await box(beside(page))).width;
  const at = await box(handle);
  const drag = async (dx: number) => {
    const from = await box(handle);
    await page.mouse.move(from.x + 4, at.y + 200);
    await page.mouse.down();
    await page.mouse.move(from.x + 4 + dx / 2, at.y + 200);
    await page.mouse.move(from.x + 4 + dx, at.y + 200);
    await page.mouse.up();
  };
  await drag(-60);
  expect(Math.abs((await box(beside(page))).width - before - 60)).toBeLessThanOrEqual(1);
  // Neither card is pushed under what it needs.
  await drag(-900);
  expect(Math.round((await box(main(page))).width)).toBeGreaterThanOrEqual(360);
  await drag(1200);
  expect(Math.round((await box(beside(page))).width)).toBeGreaterThanOrEqual(340);
  const header = beside(page).locator("header").first();
  expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const narrow = (await box(beside(page))).width;
  await page.reload();
  await expect(titleIn(beside(page))).toBeVisible();
  await settled(page);
  expect(Math.abs((await box(beside(page))).width - narrow)).toBeLessThanOrEqual(1);
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  expect((await box(beside(page))).width).toBeGreaterThan(narrow);
  await handle.dblclick();
  expect(Math.abs((await box(beside(page))).width - before)).toBeLessThanOrEqual(1);
});

test("a link opens in the card it is in, which has its own Back", async ({ page }) => {
  await withFakeApi(page);
  await open(page, LONG.id, GUIDE);
  await expect(beside(page).getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await beside(page).getByRole("link", { name: "pricing notes" }).click();
  await expect(titleIn(beside(page))).toHaveValue(SHORT.title);
  await expect(titleIn(main(page))).toHaveValue(LONG.title);
  expect(page.context().pages()).toHaveLength(1);
  await beside(page).getByRole("button", { name: "Back", exact: true }).click();
  await expect(titleIn(beside(page))).toHaveValue(GUIDE.title);
  // With Ctrl it goes to the other one.
  await beside(page).getByRole("link", { name: "pricing notes" }).click({ modifiers: ["Control"] });
  await expect(titleIn(main(page))).toHaveValue(SHORT.title);
  await expect(titleIn(beside(page))).toHaveValue(GUIDE.title);
  expect(page.context().pages()).toHaveLength(1);
  await beside(page).getByRole("button", { name: "Make this the main page" }).click();
  await expect(titleIn(main(page))).toHaveValue(GUIDE.title);
  await expect(beside(page)).toHaveCount(0);
});

test("a page is never open twice", async ({ page }) => {
  await withFakeApi(page);
  await open(page);
  await inMenu(page, LONG.title).click({ modifiers: ["Control"] });
  await expect(titleIn(beside(page))).toHaveValue(ROADMAP.title);
  await inMenu(page, ROADMAP.title).click();
  await expect(titleIn(main(page))).toHaveValue(ROADMAP.title);
  await expect(beside(page)).toHaveCount(0);
});

test("what is written in a card is sent as that card's page", async ({ page }) => {
  const { seen } = await withFakeApi(page);
  await open(page);
  await beside(page).locator(".keeper-editor").getByText("Three plans").click();
  await page.keyboard.type("Hello ");
  const sent = (id: string) => seen.filter((s) => s.method !== "GET" && s.path.endsWith(`/pages/${id}/doc`)).length;
  await expect.poll(() => sent(ROADMAP.id)).toBeGreaterThan(0);
  expect(sent(LONG.id)).toBe(0);
  await expect(main(page).locator(".keeper-editor")).not.toContainText("Hello");
});

test("there is one second card: Ask, comments and history take their turn in it", async ({ page }) => {
  await withFakeApi(page);
  await open(page);
  await main(page).getByRole("button", { name: "Comments" }).click();
  await expect(beside(page).getByRole("complementary", { name: "Comments" })).toBeVisible();
  await expect(titleIn(beside(page))).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/p/${LONG.id}$`));
  await main(page).getByRole("button", { name: "History" }).click();
  await expect(beside(page).getByRole("complementary", { name: "Page history" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Comments" })).toHaveCount(0);
  await page.keyboard.press("Control+j");
  const ask = beside(page).getByRole("complementary", { name: "Chat" });
  await expect(ask).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Page history" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "History" })).toHaveAttribute("aria-pressed", "false");
  // Ask stays while the page changes; a page's own panel goes with it.
  await inMenu(page, GUIDE.title).click();
  await expect(titleIn(main(page))).toHaveValue(GUIDE.title);
  await expect(ask).toBeVisible();
  expect(Math.round((await box(ask)).width)).toBe(Math.round((await box(beside(page))).width) - 2);
  await page.screenshot({ path: "pictures/desktop-ask.png" });
  await page.keyboard.press("Control+j");
  await expect(beside(page)).toHaveCount(0);
  await main(page).getByRole("button", { name: "Comments" }).click();
  await expect(beside(page)).toBeVisible();
  await inMenu(page, LONG.title).click();
  await expect(titleIn(main(page))).toHaveValue(LONG.title);
  await expect(beside(page)).toHaveCount(0);
});

test("a page beside another has its own comments, over itself", async ({ page }) => {
  await withFakeApi(page);
  await open(page);
  await beside(page).getByRole("button", { name: "Comments" }).click();
  const comments = beside(page).getByRole("complementary", { name: "Comments" });
  await expect(comments).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(comments).toHaveCount(0);
  await expect(titleIn(beside(page))).toHaveValue(ROADMAP.title);
});

test("a transcript opens beside its meeting, and one in the second card over it", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(path(CALL.id));
  await main(page).getByRole("button", { name: /transcript/i }).first().click();
  await expect(beside(page).getByRole("complementary", { name: "Transcript" })).toBeVisible();
  await page.screenshot({ path: "pictures/desktop-transcript.png" });
  await page.goto(`${path(LONG.id)}?beside=${CALL.id}`);
  await expect(titleIn(beside(page))).toHaveValue(CALL.title);
  await settled(page);
  expect(await beside(page).locator("[data-page-scroll]").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await beside(page).getByRole("button", { name: /transcript/i }).first().click();
  await expect(beside(page).getByRole("complementary", { name: "Transcript" })).toBeVisible();
  await expect(titleIn(main(page))).toHaveValue(LONG.title);
});

test("with less room the menu steps aside, and comes from the edge", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await withFakeApi(page);
  await open(page);
  await expect(menu(page)).toBeHidden();
  const [a, b] = [await box(main(page)), await box(beside(page))];
  expect(Math.round(a.x)).toBe(8);
  expect(Math.round(b.x + b.width)).toBe(1092);
  await page.mouse.move(400, 300);
  await page.mouse.move(3, 300);
  await expect(menu(page)).toBeVisible();
  // Over the page: nothing under it moved.
  expect((await box(main(page))).x).toBe(a.x);
  await page.screenshot({ path: "pictures/desktop-menu-over.png" });
  await page.mouse.move(120, 300);
  await expect(menu(page)).toBeVisible();
  await page.mouse.move(700, 300);
  await expect(menu(page)).toBeHidden();
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await beside(page).getByRole("button", { name: "Close the second page" }).click();
  await expect(menu(page)).toBeVisible();
  // It comes back beside the page, which makes room as it does.
  await expect.poll(async () => (await box(main(page))).x).toBe(264);
});

test("in a narrow window the second card lies over the page", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 720 });
  await withFakeApi(page);
  await page.goto(path(LONG.id));
  await expect(titleIn(main(page))).toBeVisible();
  await expect(menu(page)).toBeHidden();
  const before = await box(main(page));
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await inMenu(page, ROADMAP.title).click({ modifiers: ["Control"] });
  await expect(titleIn(beside(page))).toHaveValue(ROADMAP.title);
  await settled(page);
  expect(await box(main(page))).toEqual(before);
  const b = await box(beside(page));
  expect(b.width).toBe(440);
  expect(Math.round(b.x + b.width)).toBe(812);
  await expect(page.getByRole("separator", { name: "Width of the second card" })).toBeHidden();
  await page.screenshot({ path: "pictures/desktop-narrow.png" });
});
