import { expect, test, type Page } from "@playwright/test";
import { LONG, SLUG, withFakeApi } from "./fake-api";

const asApp = (page: Page, titleBar: string) =>
  page.addInitScript((bar) => Object.defineProperty(window, "__KEEPER_DESKTOP__", { value: Object.freeze({ scheme: "keeper", version: "9", platform: "macos", titleBar: bar }) }), titleBar);

test("without a title bar the menu and the top bar leave room for the three buttons", async ({ page }) => {
  await asApp(page, "overlay");
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${LONG.id}`);
  const strip = page.locator(".app-sidebar .window-strip");
  await expect(strip).toBeVisible();
  await expect(strip).toHaveAttribute("data-tauri-drag-region", /.*/);
  expect((await page.locator(".app-sidebar").getByRole("button", { name: /Field Notes/ }).first().boundingBox())!.y).toBeGreaterThanOrEqual(36);
  await expect(page.locator(".window-drag")).toBeHidden();
  await page.screenshot({ path: "pictures/desktop-window.png" });
  // The menu away: its button is beside the three, not under them.
  await page.keyboard.press(process.platform === "darwin" ? "Meta+\\" : "Control+\\");
  const open = page.getByRole("button", { name: "Open sidebar" });
  await expect(open).toBeVisible();
  await expect.poll(async () => (await open.boundingBox())!.x).toBeGreaterThanOrEqual(76);
});

test("with the system's title bar nothing moves", async ({ page }) => {
  await asApp(page, "system");
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  await expect(page.locator(".app-sidebar").getByRole("button", { name: /Field Notes/ }).first()).toBeVisible();
  await expect(page.locator(".window-strip")).toBeHidden();
});
