import { expect, test, type Locator, type Page } from "@playwright/test";
import { GUIDE, LONG, SHORT, SLUG, withFakeApi } from "./fake-api";

/**
 * The website on a phone against the design the phone apps were built to
 * (keeper-phones KZ-20): the numbers are the design's, measured in the browser.
 */
const picture = (page: Page, name: string) => page.screenshot({ path: `pictures/${test.info().project.name}-look-${name}.png` });
const android = () => test.info().project.name === "android";

async function open(page: Page, path: string, dark = false) {
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
  await withFakeApi(page, { calendar: true });
  await page.goto(`/w/${SLUG}${path}`);
  await expect(page.locator("main h1, main textarea.page-title").first()).toBeVisible();
}

/** What a browser made of an element: its letters, its size, its corners and its colours. */
const look = (at: Locator) =>
  at.first().evaluate((el) => {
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

const LIGHT = { background: "rgb(255, 255, 255)", side: "rgb(244, 244, 248)", ink: "rgb(28, 27, 46)", muted: "rgb(92, 90, 114)", selected: "rgb(239, 239, 245)", violet: "rgb(63, 59, 125)" };
const DARK = { background: "rgb(24, 23, 32)", side: "rgb(30, 29, 40)", ink: "rgb(233, 232, 242)", muted: "rgb(169, 167, 191)", selected: "rgb(43, 42, 55)", violet: "rgb(165, 160, 230)" };

for (const [theme, C] of [
  ["light", LIGHT],
  ["dark", DARK],
] as const) {
  test(`Home, ${theme}`, async ({ page }) => {
    await open(page, "/home", theme === "dark");
    const own = android() ? "Roboto" : "-apple-system";
    expect(await look(page.locator("body"))).toMatchObject({ font: own, size: 16, color: C.ink, background: C.background });
    expect(await look(page.locator("main h1"))).toMatchObject({ font: "Familjen Grotesk Variable", size: 34, weight: "700", left: 20 });
    expect(await look(page.locator(".home-date"))).toMatchObject({ font: own, size: 16, color: C.muted });
    expect(await look(page.getByRole("heading", { name: "Recent pages" }))).toMatchObject({ font: "Familjen Grotesk Variable", size: 20, weight: "700" });
    expect(await look(page.locator(".home-more"))).toMatchObject({ size: 15, weight: "600", color: C.violet });
    // The round buttons at the top, and the way there is from there.
    expect(await look(page.getByRole("button", { name: "Open sidebar" }))).toMatchObject({ width: 44, height: 44, left: 12, top: 6 });
    expect(await look(page.locator(".app-topbar").getByRole("button", { name: "Search" }))).toMatchObject({ width: 44, height: 44, right: 12, top: 6 });
    // The foot.
    const foot = page.locator(".app-foot");
    const tall = android() ? 56 : 54;
    expect(await look(foot.getByRole("button", { name: "Write anything" }))).toMatchObject({ height: tall, radius: android() ? 20 : 27, size: 17, color: C.muted, background: android() ? C.side : C.background });
    expect(await look(foot.getByRole("button", { name: "New meeting" }))).toMatchObject({ width: tall, height: tall, background: C.ink });
    expect(await look(foot.locator(".place-nav"))).toMatchObject({ height: tall, left: 14, radius: android() ? 20 : 27 });
    // A row: a tile, a title and a line.
    const row = page.locator("main .line-in");
    expect((await look(row)).height).toBeGreaterThanOrEqual(62);
    expect(await look(row.locator(".line-tile"))).toMatchObject({ width: 40, height: 40, radius: 12, left: 20, background: C.selected });
    expect(await look(row.locator("b"))).toMatchObject({ font: own, size: 17, weight: "600" });
    expect(await look(row.locator("small"))).toMatchObject({ size: 14, color: C.muted });
    expect(await look(page.locator("main .todo-tick"))).toMatchObject({ width: 24, height: 24, radius: 8 });
    await page.waitForTimeout(300);
    await picture(page, `home-${theme}`);
  });

  test(`the side menu, ${theme}`, async ({ page }) => {
    await open(page, "/pages", theme === "dark");
    await page.getByRole("button", { name: "Open sidebar" }).click();
    const menu = page.locator(".app-sidebar");
    await expect(menu).toBeVisible();
    await expect.poll(async () => (await look(menu)).left, "the menu has come").toBe(0);
    expect(await look(menu)).toMatchObject({ background: C.side });
    const space = menu.locator(".menu-space");
    expect(await look(space)).toMatchObject({ height: 48, left: 14 });
    expect(await look(space.locator("span").first())).toMatchObject({ width: 32, height: 32, radius: 10, background: C.ink });
    const name = space.getByText("Field Notes");
    expect(await look(name)).toMatchObject({ font: "Familjen Grotesk Variable", size: 18, weight: "700" });
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "the workspace's name is cut").toBe(true);
    expect(await look(menu.getByRole("button", { name: "Inbox" }))).toMatchObject({ height: 46, radius: 14, size: 17, color: C.ink });
    // The screen it is on is a card of the page's own colour.
    expect(await look(menu.getByRole("link", { name: "All pages" }))).toMatchObject({ height: 46, weight: "600", background: C.background });
    expect(await look(menu.locator(".menu-page"))).toMatchObject({ height: 42, size: 16, radius: 14 });
    expect(await look(menu.getByRole("button", { name: "New page", exact: true }))).toMatchObject({ height: android() ? 56 : 52, radius: android() ? 18 : 26, size: 17, weight: "600", background: C.ink });
    await picture(page, `menu-${theme}`);
  });
}

test("All pages has chips, and the rest behind one button", async ({ page }) => {
  await open(page, "/pages");
  expect(await look(page.locator("main h1"))).toMatchObject({ size: 34, left: 20 });
  const chips = page.getByRole("radiogroup", { name: "Show" }).getByRole("radio");
  await expect(chips).toHaveText(["All", "Pages", "Meetings", "Mine"]);
  expect(await look(chips.nth(0))).toMatchObject({ height: 40, radius: android() ? 12 : 20, size: 15, background: LIGHT.ink, color: LIGHT.background });
  expect(await look(chips.nth(1))).toMatchObject({ background: LIGHT.selected, color: LIGHT.ink });
  const tops = await chips.evaluateAll((all) => all.map((c) => c.getBoundingClientRect().top));
  expect(new Set(tops).size, "the chips are on one line").toBe(1);
  await expect(page.getByRole("textbox", { name: "Filter by title" })).toBeHidden();
  expect(await look(page.locator("main .phone-group"))).toMatchObject({ font: android() ? "Roboto" : "-apple-system", size: 15, weight: "600", color: LIGHT.muted });
  await page.getByRole("button", { name: "Sort and more" }).click();
  await page.getByRole("menuitemradio", { name: "By title" }).click();
  // By title it is one list, with no days.
  await expect(page.locator("main .phone-group")).toHaveCount(0);
});

test("the title comes into the header once it has gone up, and the header fades in", async ({ page }) => {
  await open(page, `/p/${LONG.id}`);
  const name = page.locator(".app-topbar-name");
  await expect(name).toHaveCSS("opacity", "0");
  expect(await look(page.locator("main textarea.page-title"))).toMatchObject({ font: "Familjen Grotesk Variable", size: 34, weight: "700", left: 22 });
  expect(await look(page.locator("main .page-icon"))).toMatchObject({ width: 62, height: 62, radius: 19 });
  await expect(page.locator("main").getByRole("heading", { name: /^Part 1:/ })).toBeVisible();
  const words = page.locator("main .bn-editor [data-content-type=paragraph]");
  expect(await look(words)).toMatchObject({ font: android() ? "Roboto" : "-apple-system", size: 17, left: 22 });
  // The header's last button ends where the first begins, from its own side.
  const width = page.viewportSize()!.width;
  const first = (await page.getByRole("button", { name: "Open sidebar" }).boundingBox())!;
  const last = (await page.locator(".app-topbar").getByRole("button", { name: "More" }).boundingBox())!;
  expect([first.x, width - last.x - last.width].map(Math.round)).toEqual([12, 12]);
  await picture(page, "page");
  await page.locator("main").evaluate((el) => el.scrollTo(0, 500));
  await expect(name).toHaveText(LONG.title);
  await expect(name).toHaveCSS("opacity", "1");
  expect(await look(name)).toMatchObject({ size: android() ? 20 : 17, weight: android() ? "500" : "600" });
  await picture(page, "page-read");
  await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
  await expect(name).toHaveCSS("opacity", "0");
});

test("a page opened from another has a way back, one chosen in the menu has the menu", async ({ page }) => {
  await open(page, "/home");
  const back = page.getByRole("button", { name: "Back", exact: true });
  const places = page.getByRole("button", { name: /^Home, Meetings or Ask/ });
  await expect(back).toHaveCount(0);
  await page.locator("main").getByRole("link", { name: /Pricing notes/ }).click();
  await expect(page).toHaveURL(new RegExp(SHORT.id));
  await expect(back).toBeVisible();
  await expect(page.getByRole("button", { name: "Open sidebar" })).toBeHidden();
  await expect(places).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ask about this page" })).toBeVisible();
  await picture(page, "page-opened");
  await back.click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(back).toHaveCount(0);
  await expect(places).toBeVisible();
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await page.locator(".app-sidebar").getByRole("link", { name: GUIDE.title }).click();
  await expect(page).toHaveURL(new RegExp(GUIDE.id));
  await expect(page.getByRole("button", { name: "Open sidebar" })).toBeVisible();
  await expect(back).toHaveCount(0);
  await expect(places).toBeVisible();
});

test("the pencil writes at the end of the page", async ({ page }) => {
  await open(page, `/p/${SHORT.id}`);
  await expect(page.locator("main").getByText("Three plans")).toBeVisible();
  await page.getByRole("button", { name: "Write on this page" }).click();
  await expect(page.locator("main [contenteditable=true]").first()).toBeFocused();
  // Nothing between the words and the keyboard.
  await expect(page.locator(".app-foot")).toBeHidden();
});

test("a finger kept on a page in the menu opens its menu, and not the page", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium takes a real touch here");
  await open(page, "/home");
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await page.waitForTimeout(600);
  const box = (await page.locator(".app-sidebar").getByRole("link", { name: GUIDE.title }).boundingBox())!;
  const at = [{ x: box.x + 60, y: box.y + box.height / 2 }];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at });
  await page.waitForTimeout(700);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.getByRole("menuitem", { name: "Add a page inside" })).toBeVisible();
  await expect(page).toHaveURL(/\/home$/);
  await picture(page, "menu-held");
});
