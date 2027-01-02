import { expect, test, type Page } from "@playwright/test";
import { CALL, INNER, LONG, SLUG, unknown, withFakeApi } from "./fake-api";
import { drag } from "./finger";

const HOME = `/w/${SLUG}/home`;
const places = (page: Page) => page.getByRole("navigation", { name: "Places" });
const opener = (page: Page) => page.getByRole("button", { name: /^Home, Meetings or Ask/ });
const menu = (page: Page) => page.locator(".app-sidebar");
const card = (page: Page) => page.locator(".app-card");
const left = async (page: Page) => (await card(page).boundingBox())!.x;
const picture = (page: Page, name: string) => page.screenshot({ path: `pictures/${test.info().project.name}-${name}.png` });

async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator("main")).toBeVisible();
  await expect(page.getByText("Couldn't load your workspace.")).toHaveCount(0);
}

/** The foot measured: inside the screen, nothing over anything else, big enough for a thumb, no words cut. */
async function footIsTidy(page: Page) {
  const { width, height } = page.viewportSize()!;
  const parts = await page.locator(".app-foot").evaluate((foot) =>
    [...foot.querySelectorAll("button")]
      .filter((b) => b.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !b.closest("[inert]"))
      .map((b) => {
        const { left, right, top, bottom } = b.getBoundingClientRect();
        const cut = [b, ...b.querySelectorAll("*")].some((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 1 && getComputedStyle(el).overflowX !== "visible");
        return { name: b.getAttribute("aria-label") ?? b.textContent ?? "", left, right, top, bottom, cut };
      }),
  );
  expect(parts.length).toBeGreaterThan(1);
  for (const a of parts) {
    expect(a.left, a.name).toBeGreaterThanOrEqual(8);
    expect(a.right, a.name).toBeLessThanOrEqual(width - 8);
    expect(a.bottom, a.name).toBeLessThanOrEqual(height);
    expect(Math.min(a.right - a.left, a.bottom - a.top), `${a.name}: size`).toBeGreaterThanOrEqual(44);
    expect(a.cut, `${a.name}: cut`).toBe(false);
    for (const b of parts) if (a !== b) expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${a.name} over ${b.name}`).toBe(true);
  }
}

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
});
test.afterEach(() => {
  expect(errors, "errors thrown in the page").toEqual([]);
});
test.afterAll(() => {
  if (unknown.size) process.stdout.write(`answered 404:\n${[...unknown].sort().join("\n")}\n`);
});

test("the favorites are a line under the greeting, pushed sideways (KL-7)", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  const favorites = page.locator("main").getByRole("region", { name: "Favorites" });
  const first = favorites.getByRole("link", { name: LONG.title });
  await expect(first).toBeVisible();
  const own = (await first.boundingBox())!;
  const greeting = (await page.getByRole("heading", { name: /Ada$/ }).boundingBox())!;
  expect(own.y).toBeGreaterThan(greeting.y + greeting.height - 1);
  expect(own.height).toBeGreaterThanOrEqual(44);
  // The line may be wider than the screen; the page never is.
  expect(await page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await picture(page, "home-favorites");
});

test("Home has the foot and no tab bar", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  await expect(page.getByRole("heading", { name: /Ada$/ })).toBeVisible();
  await expect(opener(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Write anything" })).toHaveCount(1);
  await expect(page.locator(".app-foot").getByRole("button", { name: "New meeting" })).toBeVisible();
  await expect(page.locator(".app-tabbar")).toHaveCount(0);
  await expect(page.getByText("Send Tomás the export")).toBeVisible();
  await picture(page, "home");
  await footIsTidy(page);
  // The last thing on the page is not under the foot.
  const main = page.locator("main");
  await main.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const last = await main.evaluate((el) => Math.max(...[...el.querySelectorAll("a, button, p, li")].filter((x) => x.checkVisibility()).map((x) => x.getBoundingClientRect().bottom)));
  expect(last).toBeLessThanOrEqual((await opener(page).boundingBox())!.y + 1);
  // Nothing sticks out at the side.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("the button opens the side menu, and the page closes it", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  await expect(menu(page)).toBeHidden();
  const button = page.getByRole("button", { name: "Open sidebar" });
  await button.click();
  await expect(menu(page)).toBeVisible();
  await expect.poll(() => left(page)).toBeGreaterThan(250);
  await expect(menu(page).getByRole("button", { name: "Search" })).toBeVisible();
  await expect(menu(page).getByRole("link", { name: "All pages" })).toBeVisible();
  // They are at the foot instead.
  await expect(menu(page).getByRole("link", { name: "Home", exact: true })).toBeHidden();
  await expect(menu(page).getByRole("link", { name: /^Meetings/ })).toBeHidden();
  await page.waitForTimeout(500);
  await picture(page, "menu");
  await page.getByRole("button", { name: "Close the side menu" }).click({ position: { x: 20, y: 300 } });
  await expect(menu(page)).toBeHidden();
  expect(await left(page)).toBe(0);
  await expect(button).toBeFocused();
});

test("a page chosen in the side menu opens, and the menu goes", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await menu(page).getByRole("link", { name: "Pricing notes" }).first().click();
  await expect(page).toHaveURL(/\/p\/pg_0+2$/);
  await expect(menu(page)).toBeHidden();
  await expect(page.locator("main").getByText("Three plans")).toBeVisible();
});

test("the arrows of the side menu's pages go with the menu", async ({ page }) => {
  await withFakeApi(page, { tree: true });
  await open(page, HOME);
  // A hidden menu has no arrow in view: these are not under the page but over it.
  const arrows = page.locator(".app-sidebar button").and(page.getByLabel(/^(Expand|Collapse)$/));
  await expect(arrows.first()).toBeAttached();
  await expect(arrows.filter({ visible: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Open sidebar" }).click();
  const rows = menu(page).getByRole("treeitem");
  await rows.filter({ hasText: LONG.title }).getByRole("button", { name: "Expand" }).first().click();
  await rows.filter({ hasText: INNER.title }).getByRole("button", { name: "Expand" }).last().click();
  await expect(menu(page).getByRole("link", { name: "Second day" })).toBeVisible();
  await expect(menu(page).getByRole("button", { name: "Collapse" })).toHaveCount(2);
  await menu(page).getByRole("link", { name: LONG.title }).last().click();
  await expect(menu(page)).toBeHidden();
  await expect(page.locator(".page-title")).toHaveValue(LONG.title);
  await expect(arrows).toHaveCount(2);
  await expect(arrows.filter({ visible: true })).toHaveCount(0);
  await picture(page, "arrows");
});

test("Escape closes the side menu", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await expect(menu(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
});

test("a pull to the right takes the page with it", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  const lift = await drag(page, [90, 420], [290, 424], { hold: true, ms: 400 });
  // Under the finger: as far as it went, less the first few pixels that make it a pull.
  const held = await left(page);
  expect(held).toBeGreaterThan(165);
  expect(held).toBeLessThan(205);
  await picture(page, "pull");
  await lift();
  await expect.poll(() => left(page)).toBeGreaterThan(300);
  // And back, with a pull to the left.
  await drag(page, [360, 420], [120, 420]);
  await expect(menu(page)).toBeHidden();
  expect(await left(page)).toBe(0);
  await expect(page).toHaveURL(new RegExp(`${HOME}$`));
});

test("a short, slow pull lets the page fall back", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  await drag(page, [90, 420], [170, 420], { ms: 1200 });
  await expect(menu(page)).toBeHidden();
  expect(await left(page)).toBe(0);
});

test("reading down is not a pull", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium takes a real touch here");
  await withFakeApi(page);
  await open(page, `/w/${SLUG}/p/${LONG.id}`);
  await expect(page.locator("main").getByRole("heading", { name: /^Part 1:/ })).toBeVisible();
  await drag(page, [200, 600], [212, 250]);
  await expect.poll(() => page.locator("main").evaluate((el) => el.scrollTop)).toBeGreaterThan(200);
  await expect(menu(page)).toBeHidden();
});

test("the one button opens to three names and goes there", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  await opener(page).click();
  const row = places(page);
  await expect(row.getByRole("button", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await page.waitForTimeout(500);
  await picture(page, "places");
  // The names fill the row.
  const box = (await row.boundingBox())!;
  expect(box.width).toBeGreaterThan(page.viewportSize()!.width - 40);
  await row.getByRole("button", { name: /^Meetings/ }).click();
  await expect(page).toHaveURL(/\/meetings$/);
  await expect(page.getByRole("heading", { name: "Meetings", exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  await picture(page, "meetings");
  await footIsTidy(page);
  await opener(page).click();
  await row.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Chat" })).toBeVisible();
  await page.waitForTimeout(400);
  await picture(page, "ask");
  await page.getByRole("complementary", { name: "Chat" }).getByRole("button", { name: /^Home, Meetings or Ask/ }).click();
  await page.getByRole("complementary", { name: "Chat" }).getByRole("button", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${HOME}$`));
  await expect(page.getByRole("complementary", { name: "Chat" })).toHaveCount(0);
});

test("a tap elsewhere closes the three names", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  await opener(page).click();
  await expect(places(page)).toHaveAttribute("data-open", "");
  await page.getByRole("heading", { name: "Recent pages" }).click();
  await expect(places(page)).not.toHaveAttribute("data-open", "");
});

test("press, slide to a name and let go", async ({ page }) => {
  await withFakeApi(page);
  await open(page, HOME);
  const box = (await opener(page).boundingBox())!;
  const y = box.y + box.height / 2;
  await drag(page, [box.x + 20, y], [page.viewportSize()!.width / 2, y], { ms: 500 });
  await expect(page).toHaveURL(/\/meetings$/);
  await expect(menu(page)).toBeHidden();
});

test("on a page the foot steps away while reading down", async ({ page }) => {
  await withFakeApi(page);
  await open(page, `/w/${SLUG}/p/${LONG.id}`);
  await expect(page.locator("main").getByRole("heading", { name: /^Part 1:/ })).toBeVisible();
  const ask = page.getByRole("button", { name: "Ask about this page" });
  await expect(ask).toBeVisible();
  await page.waitForTimeout(400);
  await picture(page, "page");
  await footIsTidy(page);
  const main = page.locator("main");
  for (const top of [200, 400, 600]) await main.evaluate((el, y) => el.scrollTo(0, y), top);
  await expect(ask).toBeHidden();
  await picture(page, "page-reading");
  await main.evaluate((el) => el.scrollTo(0, 480));
  await expect(ask).toBeVisible();
  // While writing nothing stands between the words and the keyboard.
  await page.locator("main [contenteditable=true]").getByText("The person sees").nth(3).click();
  await expect(ask).toBeHidden();
});

test("the same words are saved or asked", async ({ page }) => {
  const { seen } = await withFakeApi(page);
  await open(page, HOME);
  await page.getByRole("button", { name: "Write anything" }).click();
  await page.getByRole("textbox", { name: "Your note" }).fill("What did we decide about pricing?");
  await expect(page.getByRole("button", { name: /^Save to: (Pricing notes|A new page)$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await page.waitForTimeout(300);
  await picture(page, "write");
  await page.getByRole("radio", { name: "Ask" }).click();
  await expect(page.getByRole("textbox", { name: "Your question" })).toHaveValue("What did we decide about pricing?");
  await picture(page, "write-ask");
  await page.getByRole("dialog").getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Chat" })).toBeVisible();
  await expect.poll(() => seen.filter((s) => s.method === "POST" && s.path.endsWith("/chats")).length).toBe(1);
});

test("a meeting's page has its own bar at the foot", async ({ page }) => {
  await withFakeApi(page);
  await open(page, `/w/${SLUG}/p/${CALL.id}`);
  await expect(page.getByRole("tablist", { name: "Notes or transcript" })).toBeVisible();
  await expect(page.locator(".app-foot")).toBeHidden();
  await page.waitForTimeout(300);
  await picture(page, "meeting");
});

test("All pages, in the dark", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await withFakeApi(page);
  await open(page, `/w/${SLUG}/pages`);
  await expect(page.locator("main").getByRole("link", { name: "Roadmap for spring" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New page", exact: true })).toBeVisible();
  await picture(page, "pages-dark");
  await footIsTidy(page);
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await page.waitForTimeout(800);
  await picture(page, "menu-dark");
});
