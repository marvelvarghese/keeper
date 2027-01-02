import { expect, test } from "@playwright/test";
import { CALL, GUIDE, ROADMAP, SLUG, withFakeApi } from "./fake-api";

// KE-9: what was left open comes back before a meeting.
test("Home has tomorrow's meeting with what was left open, each line leading to its page", async ({ page }) => {
  const { seen } = await withFakeApi(page, { before: true });
  await page.goto(`/w/${SLUG}/home`);
  const before = page.locator("main").getByRole("region", { name: "Before the meeting" });
  await expect(before).toBeVisible();
  await expect(page.locator("main").getByText(/^Tomorrow, 10:00$/)).toBeVisible();
  await expect(before.getByRole("link", { name: "Send Vijay the price list" })).toHaveAttribute("href", new RegExp(`/p/${CALL.id}$`));
  await expect(before.getByRole("link", { name: "Draft the plan for spring" })).toHaveAttribute("href", new RegExp(`/p/${GUIDE.id}$`));
  await expect(before).toContainText("Vijay: find a designer");
  await expect(before).toContainText("Who signs the contract?");
  await expect(before.getByRole("listitem").filter({ hasText: ROADMAP.title })).toContainText("2 boxes to tick");
  await expect(before).toContainText("The pilot starts in March");
  const asked = seen.find((s) => s.path.endsWith("/meeting-briefs"))!.body as { event: { title: string; ownAddress: string }; names: string[] };
  expect([asked.event.title, asked.event.ownAddress, asked.names]).toEqual(["Vijay and Ada", "ada@example.com", ["Ada"]]);
  await page.screenshot({ path: "pictures/desktop-before.png" });
  await before.getByRole("link", { name: ROADMAP.title }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${ROADMAP.id}$`));
});

test("with nothing left open Home says nothing of tomorrow", async ({ page }) => {
  await withFakeApi(page, { calendar: true });
  await page.goto(`/w/${SLUG}/home`);
  await expect(page.locator("main").getByText("Two meetings today")).toBeVisible();
  await expect(page.locator("main").getByRole("region", { name: "Before the meeting" })).toHaveCount(0);
});

test("a meeting made by hand asks by its title, until it is recorded", async ({ page }) => {
  const { seen } = await withFakeApi(page, { before: true, call: { state: "idle", calendarEvent: null, startedAt: null, endedAt: null } });
  await page.goto(`/w/${SLUG}/p/${CALL.id}`);
  await expect(page.locator("main").getByRole("region", { name: "Before the meeting" })).toContainText("Send Vijay the price list");
  expect(seen.find((s) => s.path.endsWith("/meeting-briefs"))!.body).toEqual({ title: CALL.title, names: ["Ada"], pageId: CALL.id });
});
