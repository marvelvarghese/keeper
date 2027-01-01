import { expect, test } from "@playwright/test";
import { SLUG, withFakeApi } from "./fake-api";

test("a wide screen keeps its sidebar and has no foot", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/home`);
  const sidebar = page.locator(".app-sidebar");
  await expect(sidebar.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "New page", exact: true })).toBeVisible();
  expect((await sidebar.boundingBox())!.width).toBe(264);
  await expect(page.locator(".app-foot")).toBeHidden();
  await expect(page.locator("main").getByRole("textbox", { name: "Your note" })).toBeVisible();
  await page.screenshot({ path: "pictures/desktop-home.png" });
  await page.keyboard.press("Control+\\");
  await expect(sidebar).toBeHidden();
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await expect(sidebar).toBeVisible();
});

test("All pages stays a table", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/pages`);
  await expect(page.locator("main table").getByRole("link", { name: "Office move" })).toBeVisible();
  await expect(page.locator("main").getByRole("columnheader", { name: "Created by" })).toBeVisible();
  await expect(page.locator("main").getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
  await page.screenshot({ path: "pictures/desktop-pages.png" });
});
