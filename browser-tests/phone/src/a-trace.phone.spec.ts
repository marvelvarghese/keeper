import { test, type Page } from "@playwright/test";
import { SHORT, SLUG, withFakeApi } from "./fake-api";

/** For the one failure that Chromium alone has: what the page holds after going back. To be taken out again. */
const held = (page: Page) =>
  page.evaluate(() => {
    const key = Object.keys(document).find((k) => k.startsWith("__reactContainer"));
    let fiber = key ? (document as unknown as Record<string, { return: unknown; stateNode: Record<string, unknown> }>)[key]! : null;
    while (fiber?.return) fiber = fiber.return as typeof fiber;
    const root = fiber?.stateNode;
    return {
      at: location.pathname.slice(-10),
      main: document.querySelector("main")?.textContent?.slice(0, 40),
      back: document.querySelectorAll('button[aria-label="Back"]').length,
      pending: root?.pendingLanes,
      suspended: root?.suspendedLanes,
      waits: Boolean(root?.cancelPendingCommit),
      state: Object.keys(history.state ?? {}).join(),
      sheets: [...document.querySelectorAll("link")].filter((l) => l.rel === "stylesheet").map((l) => `${l.href.slice(-12)}:${l.sheet ? "in" : "out"}`).join(" "),
    };
  });

for (const how of ["tap", "browser", "tap, later"] as const)
  test(`trace: back by ${how}`, async ({ page }) => {
    page.on("console", (m) => console.log("console", m.type(), m.text().slice(0, 300)));
    page.on("pageerror", (e) => console.log("pageerror", String(e.stack).slice(0, 600)));
    await page.addInitScript(() => addEventListener("popstate", (e) => console.log("popstate", location.pathname.slice(-10), String(Boolean(e.state?.__NA))), true));
    await withFakeApi(page, { calendar: true });
    await page.goto(`/w/${SLUG}/home`);
    await page.locator("main").getByRole("link", { name: /Pricing notes/ }).click();
    await page.getByRole("button", { name: "Back", exact: true }).waitFor();
    if (how === "tap, later") await page.waitForTimeout(2500);
    console.log(how, "before", JSON.stringify(await held(page)));
    if (how === "browser") await page.goBack();
    else await page.getByRole("button", { name: "Back", exact: true }).click();
    for (const ms of [50, 300, 1000, 2500]) {
      await page.waitForTimeout(ms);
      console.log(how, ms, JSON.stringify(await held(page)));
    }
    void SHORT;
  });
