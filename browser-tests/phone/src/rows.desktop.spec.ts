import { expect, test } from "@playwright/test";
import { BOOK_ROWS, BOOKS, SLUG, withFakeApi } from "./fake-api";

const [FIRST, SECOND, THIRD] = BOOK_ROWS as [(typeof BOOK_ROWS)[number], (typeof BOOK_ROWS)[number], (typeof BOOK_ROWS)[number]];

test("a row opens beside its database, and the arrows step through the view", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${BOOKS.id}`);
  const beside = page.locator(".app-beside");
  const title = beside.getByRole("textbox", { name: "Page title" });
  const row = page.locator(".app-card").getByRole("row").filter({ hasText: SECOND.title });
  await row.hover();
  await row.getByRole("button", { name: `Open ${SECOND.title}` }).click();
  await expect(title).toHaveValue(SECOND.title);
  await expect(beside.getByText("Susanna Clarke")).toBeVisible();
  await expect(beside.getByRole("group", { name: "Row 2 of 3" })).toBeVisible();
  await page.screenshot({ path: "pictures/desktop-row.png" });
  await beside.getByRole("button", { name: "Next row" }).click();
  await expect(title).toHaveValue(THIRD.title);
  await expect(beside.getByRole("button", { name: "Next row" })).toBeDisabled();
  await beside.getByRole("button", { name: "Row before" }).click();
  await beside.getByRole("button", { name: "Row before" }).click();
  await expect(title).toHaveValue(FIRST.title);
  await expect(beside.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  // Its new name is in the table at once.
  await title.fill("The lathe of heaven");
  await expect(page.locator(".app-card").getByRole("row").filter({ hasText: "The lathe of heaven" })).toBeVisible();
});

test("a link to a row opens it beside its database", async ({ page }) => {
  await withFakeApi(page);
  await page.goto(`/w/${SLUG}/p/${BOOKS.id}?peek=${THIRD.id}`);
  await expect(page.locator(".app-beside").getByRole("textbox", { name: "Page title" })).toHaveValue(THIRD.title);
  await expect(page).toHaveURL(new RegExp(`/p/${BOOKS.id}\\?beside=${THIRD.id}$`));
  await expect(page.locator(".app-card").getByRole("textbox", { name: "Page title" })).toHaveValue(BOOKS.title);
});
