import { expect, test } from "@playwright/test";
import { BOOK_ROWS, BOOKS, SLUG, withFakeApi } from "./fake-api";

test("on a phone a row opens as the page", async ({ page }) => {
  await withFakeApi(page);
  const row = BOOK_ROWS[1]!;
  await page.goto(`/w/${SLUG}/p/${BOOKS.id}`);
  await page.getByRole("button", { name: `Open ${row.title}` }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${row.id}$`));
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue(row.title);
  await expect(page.locator(".app-beside")).toHaveCount(0);
});
