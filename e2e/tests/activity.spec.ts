import { expect, signIn, test } from "../support/office.ts";
import { chooseOption } from "../support/select.ts";

// The Activity Feed (PRD FR-52) in a real browser, against the built app,
// Postgres and a fake GitHub: filtering by Floor and by type narrows the
// list, and new events stream in without a reload.

test("the Activity Feed filters by Floor and type, and new events stream in", async ({
  office,
  page,
}) => {
  office.github.installRepository("adrianeyre/web-shop");
  office.github.installRepository("adrianeyre/blog");
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "Floor Settings" }).click();
  for (const repository of ["web-shop", "blog"]) {
    await page
      .getByRole("button", { name: `Add adrianeyre/${repository} as a Floor` })
      .click();
  }
  await expect(page.getByText("Already a Floor")).toHaveCount(2);

  await page.getByRole("link", { name: "Activity" }).click();
  const feed = page.getByRole("list", { name: "Activity" });
  // A Floor with no Guidelines is suggested `/guidelines` by an info
  // Notice (FR-109), raised whenever its Guidelines are first read: at
  // intake, or as its admin page opens. When it lands depends on timing,
  // so it is counted apart from the entries this test follows.
  const suggestion = /No Guidelines on \S+ yet/;
  const entries = feed
    .locator(":scope > li")
    .filter({ hasNotText: suggestion });
  // The Owner's password set, the sign-in, then each Floor and its four
  // Agents.
  await expect(entries).toHaveCount(12);
  await expect(entries.last()).toContainText(
    "Security: ownerPasswords.firstSet changed, value hidden, by AI Office",
  );
  await expect(entries.nth(-2)).toContainText(
    "The Owner signed in from 127.0.0.1.",
  );
  await expect(entries.first()).toContainText("joined as QA");
  await expect(feed).toContainText(
    'Floor "blog" added for adrianeyre/blog, from the Development Floor Template.',
  );

  // One Floor: its creation and its four Agents.
  await chooseOption(page.getByLabel("Floor"), "web-shop");
  await expect(page).toHaveURL(/floorId=web-shop/);
  await expect(entries).toHaveCount(5);
  await expect(feed).not.toContainText("adrianeyre/blog");
  await expect(entries.last()).toContainText(
    'Floor "web-shop" added for adrianeyre/web-shop, from the Development Floor Template.',
  );

  // One type, too: only the Floor's creation.
  await chooseOption(page.getByLabel("Type"), "Floor added");
  await expect(page).toHaveURL(/type=floor\.created/);
  await expect(entries).toHaveCount(1);

  // Every Floor's, of that type.
  await chooseOption(page.getByLabel("Floor"), "All Floors");
  await expect(entries).toHaveCount(2);

  // A Floor's settings change in another tab: it streams in, at the top.
  await chooseOption(page.getByLabel("Type"), "All types");
  await chooseOption(page.getByLabel("Floor"), "blog");
  await expect(entries).toHaveCount(5);
  await page.evaluate(() => {
    (window as unknown as { marker: string }).marker = "same page";
  });
  const admin = await page.context().newPage();
  await admin.goto("/floor-settings/blog");
  await admin.getByLabel("Round Cap").fill("5");
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByRole("status").getByText("Saved.")).toBeVisible();

  await expect(entries).toHaveCount(6);
  await expect(entries.first()).toContainText(
    "Floor blog: roundCap 10 → 5, by Owner",
  );
  // Its admin page read its Guidelines: there are none, so it is
  // suggested `/guidelines`, once.
  await expect(feed.getByText("No Guidelines on blog yet")).toHaveCount(1);
  // Another Floor's events do not stream into this one's feed.
  await admin.goto("/floor-settings/web-shop");
  await admin.getByLabel("Round Cap").fill("4");
  await admin.getByRole("button", { name: "Save settings" }).click();
  await expect(admin.getByRole("status").getByText("Saved.")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(entries).toHaveCount(6);
  expect(
    await page.evaluate(() => (window as unknown as { marker: string }).marker),
  ).toBe("same page");
});

test("the Activity Feed loads older events as it scrolls", async ({
  office,
  page,
}) => {
  await office.setUp();
  await signIn(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Office" }),
  ).toBeVisible();
  // 120 events, more than two pages of 50.
  for (let issue = 1; issue <= 120; issue += 1) {
    await office.publish({
      type: "config.changed",
      version: 1,
      scope: "office",
      keys: [`setting${String(issue)}`],
    });
  }
  await page.getByRole("link", { name: "Activity" }).click();
  const entries = page
    .getByRole("list", { name: "Activity" })
    .locator(":scope > li");
  await expect(entries).toHaveCount(50);
  await expect(entries.first()).toContainText("setting120");
  // Scrolling to the bottom loads older events, a page at a time, until
  // there are none left: the Owner's password set, the sign-in, and every
  // one published.
  await entries.last().scrollIntoViewIfNeeded();
  await expect.poll(() => entries.count()).toBeGreaterThanOrEqual(100);
  await expect(async () => {
    await entries.last().scrollIntoViewIfNeeded();
    await expect(entries).toHaveCount(122, { timeout: 1000 });
  }).toPass();
  await expect(page.getByText("That is everything.")).toBeVisible();
  await expect(entries.last()).toContainText("ownerPasswords.firstSet");
  await expect(entries.nth(-2)).toContainText("The Owner signed in");
});
