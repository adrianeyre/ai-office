import { devices, type Page } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import { expect, signIn, test, type Office } from "../support/office.ts";

// Office Search (Office search PRD, FR-359, FR-364) in a real browser,
// against the built app, Postgres and a fake GitHub: opened with Ctrl+K,
// used by the keyboard alone, and filling the screen on a phone; and the
// box, a Notice closed since and a setting each opened at the right place.

async function officeToSearch(office: Office, page: Page): Promise<void> {
  office.github.installRepository("adrianeyre/web-shop");
  await office.setUp();
  await signIn(page);
  await page.waitForURL(({ pathname }) => pathname !== "/login");
  await page.goto("/floor-settings");
  await page
    .getByRole("button", { name: "Add adrianeyre/web-shop as a Floor" })
    .click();
  await expect(page.getByText("Already a Floor")).toBeVisible();
}

const box = (page: Page) =>
  page.getByRole("combobox", { name: "Search the Office" });
const results = (page: Page) =>
  page.getByRole("listbox", { name: "Results" }).getByRole("option");

test("search opens on any page with Ctrl+K, and a result with Enter", async ({
  office,
  page,
}) => {
  await officeToSearch(office, page);
  await page.goto("/activity");
  await expect(
    page.getByRole("heading", { level: 1, name: "Activity" }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(box(page)).toBeFocused();
  await page.keyboard.type("round cap");
  await expect(results(page)).toHaveCount(1);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectAccessible(page, `search (${colorScheme})`);
  }
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/floor-settings\/web-shop#floor-round-cap$/);
  await expect(page.getByLabel("Round Cap")).toBeFocused();
  await expect(page.getByLabel("Round Cap")).toBeInViewport();
});

test("a Notice is found, closed or open", async ({ office, page }) => {
  // The index is brought up to date every half a minute.
  test.setTimeout(120_000);
  await officeToSearch(office, page);
  await office.raiseNotice({
    kind: "info",
    title: "The aubergine is ready",
    floorId: "web-shop",
  });
  await page.goto("/notices");
  await page
    .getByRole("button", { name: /^Dismiss/ })
    .first()
    .click();
  await expect(page.getByText("The aubergine is ready")).toHaveCount(0);
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(box(page)).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await box(page).fill("aubergine");
    await expect(results(page)).toHaveCount(1, { timeout: 1000 });
  }).toPass({ timeout: 60_000 });
  await page.keyboard.press("Enter");
  const notice = page.getByRole("article", {
    name: "The Notice you searched for",
  });
  await expect(notice).toBeFocused();
  await expect(notice).toContainText("Dismissed");
});

test.describe("on a phone", () => {
  const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } =
    devices["Pixel 7"] ?? {};
  test.use({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent });

  test("a button opens search, which fills the screen", async ({
    office,
    page,
  }) => {
    await officeToSearch(office, page);
    await page.getByRole("button", { name: "Search the Office" }).tap();
    const dialog = page.getByRole("dialog", { name: "Search" });
    await expect(box(page)).toBeFocused();
    // Once it has finished opening.
    await expect
      .poll(() => dialog.boundingBox())
      .toEqual({ x: 0, y: 0, ...viewport });
    await box(page).fill("round cap");
    await results(page).first().tap();
    await expect(page.getByLabel("Round Cap")).toBeInViewport();
    await page.getByRole("button", { name: "Search the Office" }).tap();
    await expectAccessible(page, "search on a phone");
  });
});
