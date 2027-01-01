import { expect, test } from "@playwright/test";
import { CALL, SLUG, withFakeApi } from "./fake-api";

test("a meeting of the week opens beside it, and an event without notes too", async ({ page }) => {
  await withFakeApi(page, { calendar: true });
  await page.goto(`/w/${SLUG}/meetings`);
  const main = page.locator("main");
  const beside = page.locator(".app-beside");
  const review = main.getByRole("button", { name: /^Design review/ });
  await expect(review).toBeVisible();
  await expect(beside).toHaveCount(0);
  await review.click();
  await expect(beside.getByRole("heading", { name: "Design review" })).toBeVisible();
  await expect(beside.getByRole("button", { name: "Take notes and record" })).toBeVisible();
  await expect(review).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: "pictures/desktop-meetings-event.png" });

  const call = main.getByRole("button", { name: new RegExp(`^${CALL.title}`) }).first();
  await call.click();
  await expect(beside.getByText("Three plans, and the middle one")).toBeVisible();
  await expect(call).toHaveAttribute("aria-pressed", "true");
  await expect(review).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(/\/meetings\?beside=/);
  await page.screenshot({ path: "pictures/desktop-meetings-page.png" });

  await page.keyboard.press("Escape");
  await expect(beside).toHaveCount(0);
  await review.click();
  await expect(beside.getByRole("heading", { name: "Design review" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(beside).toHaveCount(0);
  await expect(review).toHaveAttribute("aria-pressed", "false");
});

test("Home has the day's meetings with a line for now", async ({ page }) => {
  await withFakeApi(page, { calendar: true });
  // A Tuesday afternoon of this week, whatever the day of the run.
  const tuesday = new Date();
  tuesday.setDate(tuesday.getDate() - ((tuesday.getDay() + 6) % 7) + 1);
  tuesday.setHours(15, 0, 0, 0);
  await page.clock.setFixedTime(tuesday);
  await page.goto(`/w/${SLUG}/home`);
  const meetings = page.locator("main").getByRole("region", { name: "Meetings" });
  await expect(meetings.getByRole("button", { name: /Design review/ })).toBeVisible();
  const rows = meetings.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toHaveAttribute("aria-label", /^Now, /);
  await page.screenshot({ path: "pictures/desktop-home-meetings.png" });
});
