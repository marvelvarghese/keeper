import { expect, test, type Page } from "@playwright/test";
import { BOOKS, CALL, SHORT, SLUG, withFakeApi } from "./fake-api";
import { DARK, LIGHT, look } from "./look";

/**
 * The phone's other screens against the design (keeper-phones KZ-21): what
 * opens over the app, Meetings and a meeting, Ask, databases and signing in.
 */
type Given = NonNullable<Parameters<typeof withFakeApi>[1]>;
const android = () => test.info().project.name === "android";
const picture = async (page: Page, name: string) => {
  await page.waitForTimeout(450);
  await page.screenshot({ path: `pictures/${test.info().project.name}-more-${name}.png` });
};

async function open(page: Page, path: string, given: Given = {}, dark = false) {
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
  const api = await withFakeApi(page, { calendar: true, ...given });
  await page.goto(`/w/${SLUG}${path}`);
  await expect(page.locator("main h1, main textarea.page-title").first()).toBeVisible();
  return api;
}

/** Nothing is wider than the phone. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test("Search is the whole screen, its field over an iPhone's keyboard and at an Android phone's top", async ({ page }) => {
  await open(page, "/home");
  await page.locator(".app-topbar").getByRole("button", { name: "Search" }).click();
  const field = page.locator(".find-bar");
  await expect(field).toBeVisible();
  const at = await look(field);
  const screen = page.viewportSize()!;
  expect(at).toMatchObject({ left: 12, right: 12, height: 50 });
  if (android()) expect(at.top).toBe(6);
  else expect(screen.height - at.top - at.height).toBe(10);
  expect(await look(page.locator(".find"))).toMatchObject({ left: 0, right: 0, top: 0, radius: 0, background: LIGHT.background });
  const row = page.locator(".find [cmdk-item]");
  expect((await look(row)).height).toBeGreaterThanOrEqual(62);
  expect(await look(row.locator("> :first-child"))).toMatchObject({ width: 40, height: 40, radius: 12, left: 20 });
  await picture(page, "search");
  await page.getByPlaceholder("Search Field Notes").fill("part 9");
  await page.getByRole("option", { name: /Onboarding, third version/ }).click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Onboarding, third version");
});

for (const [theme, C] of [["light", LIGHT], ["dark", DARK]] as const)
  test(`the note box, ${theme}: where a note goes is on it, and can be changed`, async ({ page }) => {
    await open(page, "/home", {}, theme === "dark");
    await page.getByRole("button", { name: "Write anything" }).click();
    const box = page.locator(".compose");
    await expect(box).toBeVisible();
    await page.waitForTimeout(400);
    expect(await look(box)).toMatchObject({ left: 10, right: 10, height: 214, radius: 28, background: C.background });
    expect(await look(page.getByRole("textbox", { name: "Your note" }))).toMatchObject({ size: 18, color: C.ink });
    expect(await look(page.getByRole("button", { name: "Save", exact: true }))).toMatchObject({ width: 44, height: 44 });
    await page.getByRole("textbox", { name: "Your note" }).fill("Bread, and the keys");
    await picture(page, `note-${theme}`);
    await page.getByRole("button", { name: /^Save to:/ }).click();
    const sheet = page.getByRole("dialog", { name: "Save to" });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(450);
    expect(await look(sheet)).toMatchObject(android() ? { left: 0, right: 0, radius: 34 } : { left: 8, right: 8, radius: 38 });
    await fits(page);
    await picture(page, `save-to-${theme}`);
    await sheet.getByRole("button", { name: /Roadmap for spring/ }).click();
    await expect(page.getByRole("button", { name: "Save to: Roadmap for spring" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Your note" })).toHaveValue("Bread, and the keys");
  });

test("Settings is a list, each part a screen with a way back", async ({ page }) => {
  await open(page, "/home?settings=account");
  const over = page.locator(".screen-over");
  await expect(over.locator(".phone-title")).toHaveText("Settings");
  // It comes in from the side.
  await page.waitForTimeout(450);
  expect(await look(over.locator(".phone-title"))).toMatchObject({ font: "Familjen Grotesk Variable", size: 34, left: 20 });
  await picture(page, "settings");
  await over.getByRole("button", { name: /^My account/ }).click();
  await expect(over.locator(".phone-title")).toHaveText("My account");
  await picture(page, "settings-account");
  await fits(page);
  await over.getByRole("button", { name: "Back" }).click();
  await over.getByRole("button", { name: "Open sidebar" }).click();
  await expect(over).toHaveCount(0);
});

test("the inbox is a screen with a letter for each person", async ({ page }) => {
  await open(page, "/home", { inbox: true });
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await page.locator(".app-sidebar").getByRole("button", { name: "Inbox" }).click();
  const inbox = page.getByRole("dialog", { name: "Inbox" });
  await expect(inbox.getByText("Linh Tran mentioned you in Pricing notes")).toBeVisible();
  await page.waitForTimeout(400);
  expect(await look(inbox)).toMatchObject({ left: 0, right: 0, top: 0 });
  expect(await look(inbox.locator(".letter"))).toMatchObject({ width: 38, height: 38, left: 20 });
  await picture(page, "inbox");
  await inbox.getByRole("button", { name: /Linh Tran mentioned you in Pricing notes/ }).click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue(SHORT.title);
});

test("a database: its views as chips, and each as the design has it", async ({ page }) => {
  const { seen } = await open(page, `/p/${BOOKS.id}`, { shelf: true });
  const stages = page.getByRole("tab", { name: "Stages" });
  await expect(stages).toBeVisible();
  expect(await look(stages)).toMatchObject({ height: 40, radius: android() ? 12 : 20, size: 15, background: LIGHT.ink });
  const card = page.locator(".db-card");
  expect(await look(card)).toMatchObject({ width: 286, radius: 20, background: LIGHT.side, size: 17 });
  expect(await look(page.locator('.db-column-head .db-chip[data-group="In progress"]'))).toMatchObject({ radius: 10, color: LIGHT.violet });
  await fits(page);
  await picture(page, "database-board");
  await page.getByRole("tab", { name: "List" }).click();
  expect((await look(page.locator('[aria-label="Database"] .line-in'))).height).toBe(62);
  await picture(page, "database-list");
  await page.getByRole("tab", { name: "Table" }).click();
  await expect(page.getByRole("grid")).toBeVisible();
  await picture(page, "database-table");
  await page.getByRole("tab", { name: "Month" }).click();
  const day = page.locator(".db-month > button");
  expect(await look(day)).toMatchObject({ height: 48, radius: 14 });
  await page.getByRole("button", { name: "15, 1 row" }).click();
  await expect(page.locator('[aria-label="Database"]').getByRole("button", { name: "Piranesi" })).toBeVisible();
  await picture(page, "database-month");
  // What narrows and orders it is behind the header's button, and a new row at the foot.
  await expect(page.getByRole("button", { name: "Filter", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Filter and sort" }).click();
  await expect(page.getByRole("button", { name: "Filter", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask about this page" })).toBeHidden();
  await page.locator(".app-foot").getByRole("button", { name: "New row" }).click();
  await expect.poll(() => seen.filter((s) => s.method === "POST" && s.path.includes(BOOKS.id) && !s.path.endsWith("/query") && !s.path.endsWith("/room-ticket")).length).toBe(1);
});

test("sharing comes up as a sheet, and goes with a tap beside it", async ({ page }) => {
  await open(page, `/p/${SHORT.id}`);
  await page.locator(".app-topbar").getByRole("button", { name: "Share" }).click();
  const sheet = page.getByRole("dialog", { name: "Share" });
  await expect(sheet.getByRole("tab", { name: "Publish" })).toBeVisible();
  await page.waitForTimeout(400);
  const at = await look(sheet);
  expect(at).toMatchObject(android() ? { left: 0, right: 0 } : { left: 8, right: 8, radius: 38 });
  expect(page.viewportSize()!.height - at.top - at.height).toBe(android() ? 0 : 8);
  await fits(page);
  await picture(page, "share");
  await page.mouse.click(120, 90);
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(SHORT.id));
});

test("Meetings: a week of days, and the chosen day's meetings", async ({ page }) => {
  await open(page, "/meetings");
  const days = page.locator(".week > button");
  await expect(days).toHaveCount(7);
  expect(await look(days)).toMatchObject({ width: 48, height: 72, radius: 18 });
  await expect(page.locator('.week > [aria-pressed="true"]')).toHaveCount(1);
  await fits(page);
  await picture(page, "meetings");
});

test("a meeting: its bar over the foot, and what was said in the page", async ({ page }) => {
  await open(page, `/p/${CALL.id}`, { call: {} });
  const bar = page.locator(".meeting-bar");
  await expect(bar).toBeVisible();
  await page.waitForTimeout(450);
  console.log("bar", test.info().project.name, JSON.stringify(page.viewportSize()), await page.evaluate(() => [...document.querySelectorAll(".meeting-bar, .meeting-bar *, .meeting-bar-box, .app-foot, .page-column")].map((el) => [el.tagName, String(el.getAttribute("class")).slice(0, 40), el.getBoundingClientRect()] as const).filter(([, , r]) => r.height > 0).map(([tag, name, r]) => `${tag} ${name} ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`).join(" | ")));
  const at = await look(bar);
  expect(at).toMatchObject({ left: 14, right: 14, radius: 28 });
  expect(at.height).toBeGreaterThanOrEqual(74);
  expect(at.top).toBeGreaterThan(page.viewportSize()!.height * 0.7);
  await picture(page, "meeting");
  await page.getByRole("tab", { name: "Transcript" }).click();
  await expect(page.locator(".app-transcript")).toBeVisible();
  await fits(page);
  await picture(page, "meeting-transcript");
});

test("Ask, before a question", async ({ page }) => {
  await open(page, "/home");
  await page.getByRole("button", { name: /^Home, Meetings or Ask/ }).click();
  await page.locator(".place-nav-row").getByRole("button", { name: /^Ask/ }).click();
  await expect(page.locator(".ask-hero")).toBeVisible();
  expect(await look(page.locator(".ask-hero h1"))).toMatchObject({ font: "Familjen Grotesk Variable", size: 32, weight: "700" });
  await fits(page);
  await picture(page, "ask");
  // A place of its own, it has the menu where a page's Ask has the way back.
  await page.locator(".ask-head").getByRole("button", { name: "Open sidebar" }).click();
  await expect(page.locator(".ask-hero")).toHaveCount(0);
  await expect(page.locator(".app-sidebar").getByRole("button", { name: "Inbox" })).toBeVisible();
});

for (const theme of ["light", "dark"] as const)
  test(`signing in, ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await withFakeApi(page);
    await page.addInitScript(() => localStorage.removeItem("keeper.next.token"));
    await page.goto("/login");
    const title = page.getByRole("heading", { name: /Write it down/ });
    await expect(title).toBeVisible();
    expect(await look(title)).toMatchObject({ font: "Familjen Grotesk Variable", size: 40, left: 0 });
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
    expect(await look(page.getByRole("button", { name: "Continue" }))).toMatchObject({ height: 54, left: 18, right: 18, radius: android() ? 18 : 27 });
    await fits(page);
    await picture(page, `sign-in-${theme}`);
  });
