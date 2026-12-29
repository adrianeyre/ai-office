import type { Locator, Page } from "@playwright/test";

import { expectAccessible, settled } from "../support/accessibility.ts";
import { putToWork, send } from "../support/issues.ts";
import { expect, test, type Office } from "../support/office.ts";
import { chooseOption } from "../support/select.ts";

// The Issues page (its PRD, FR-788 to FR-815) in a real browser against the
// built app, Postgres and a fake GitHub: the PRD's eight scenarios with a
// keyboard alone and by touch at 360 px, and axe in light and dark. The
// stand-in sandboxes run on, so that Agents are at work.

// Says which press found nothing, rather than run out the test's own time.
test.use({ actionTimeout: 15_000 });

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/** The targets a finger could miss, as "name: width x height". */
const smallTargets = (within: Locator) =>
  within.evaluate((root) =>
    [
      ...root.querySelectorAll<HTMLElement>(
        "button, a, summary, label:has(input), textarea",
      ),
    ]
      .filter((element) => {
        const { width, height } = element.getBoundingClientRect();
        // A link within a sentence is as tall as its line (WCAG 2.5.8).
        const inline = getComputedStyle(element).display === "inline";
        return width > 1 && height > 1 && height < 43.5 && !inline;
      })
      .map((element) => {
        const { width, height } = element.getBoundingClientRect();
        return `${(element.ariaLabel ?? element.textContent).slice(0, 40)}: ${width.toFixed(0)}x${height.toFixed(0)}`;
      }),
  );

const groupOf = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}`) });
/** An issue in the list: a row on a wide screen, a card on a phone. */
const item = (page: Page, floorId: string, issue: number) =>
  page.locator(`[data-issue="${floorId}:${String(issue)}"]`);

/** The PRD's eight scenarios (§5), pressing each thing as `press` does. */
async function scenarios(
  office: Office,
  page: Page,
  how: {
    readonly phone: boolean;
    readonly press: (target: Locator) => Promise<void>;
    /** Looks at the page as it is. */
    readonly look: (what: string) => Promise<void>;
  },
): Promise<void> {
  const { phone, press, look } = how;
  const [ada, ben, cyd] = await putToWork(office, page);
  const pickerOf = async (issue: number) => {
    const found = item(page, "web-shop", issue);
    if (phone) {
      // A card has its picker in its panel.
      await press(
        found
          .getByRole("link", { name: new RegExp(`#${String(issue)}`) })
          .first(),
      );
      await press(
        page
          .getByRole("complementary")
          .getByRole("button", { name: /^Choose the Agent/ }),
      );
    } else {
      await press(found.getByRole("button", { name: /^Choose the Agent/ }));
    }
    await expect(page.getByRole("list", { name: "Agents" })).toBeVisible();
    await look(`the Agents for #${String(issue)}`);
  };
  const back = async () => {
    if (phone) {
      await press(page.getByRole("button", { name: "Back to the list" }));
    }
  };

  await test.step("1. who is on what", async () => {
    await page.goto("/");
    if (phone) {
      await press(page.getByRole("button", { name: "Open navigation" }));
    }
    await press(
      page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Issues" }),
    );
    await expect(
      page.getByRole("heading", { level: 1, name: "Issues" }),
    ).toBeVisible();
    await press(page.getByRole("button", { name: "All Floors" }));
    await expect(groupOf(page, "Working now")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(groupOf(page, "Not started")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const items = page.locator("[data-issue]");
    await expect(items).toHaveCount(2);
    // The longest running first, with its Agent.
    await expect(items.first()).toContainText("Tidy the footer");
    await expect(items.first()).toContainText(ada.name);
    await expect(items.last()).toContainText("Write a post");
    await look("All Floors");
  });

  await test.step("2. finding one", async () => {
    await press(page.getByRole("button", { name: "web-shop", exact: true }));
    const search = page.getByRole("searchbox", { name: "Search" });
    await search.focus();
    await page.keyboard.type("basket");
    if (phone) {
      await press(page.getByText(/^Filters and order/));
    }
    await chooseOption(page.getByLabel("Work State"), "Not started");
    await expect(page).toHaveURL(
      /\/issues\?floor=web-shop&q=basket&state=not_started$/,
    );
    await expect(page.getByText("3 issues.")).toBeVisible();
    await look("a search and a filter");
    await page.reload();
    await expect(page.getByText("3 issues.")).toBeVisible();
    await expect(search).toHaveValue("basket");
  });

  await test.step("7. a stranger's issue", async () => {
    const theirs = item(page, "web-shop", 5);
    await expect(theirs).toContainText("<b>Buy</b> my basket");
    await expect(theirs).toContainText("From someone else");
    const tick = theirs.getByRole("checkbox");
    // Playwright waits for what says it is disabled, unless it is told not to.
    await (phone ? tick.tap({ force: true }) : press(tick));
    await expect(tick).not.toBeChecked();
    await expect(theirs).toContainText("Adopt it in the Request Inbox first.");
    await expect(
      theirs.getByRole("link", { name: /Request Inbox/ }),
    ).toHaveAttribute("href", "/floor-settings/web-shop#request-inbox");
    await press(page.getByRole("button", { name: "Clear" }));
    await expect(page).toHaveURL(/\/issues\?floor=web-shop$/);
  });

  await test.step("3. given to Ada, who is busy", async () => {
    await pickerOf(2);
    const agents = page.getByRole("list", { name: "Agents" });
    await expect(
      agents.getByRole("listitem").filter({ hasText: ben.name }),
    ).toContainText("Free now");
    await press(agents.getByRole("button", { name: `Choose ${ada.name}` }));
    const job = page.getByTestId("screen-job");
    await expect(
      job.getByRole("heading", { name: "What will happen" }),
    ).toBeVisible();
    await expect(job).toContainText(`${ada.name} works on it: your choice.`);
    await look("the summary");
    await press(job.getByRole("button", { name: "Start", exact: true }));
    await expect(page.getByText(/^Started\./)).toBeVisible();
    await press(page.getByRole("link", { name: "Issues", exact: true }).last());
    await expect(item(page, "web-shop", 2)).toContainText(
      `Waiting for ${ada.name} (your choice)`,
      { timeout: 20_000 },
    );
    // Two others are free, and do not take it.
    expect(
      (await office.sandboxTasks()).filter(({ issue }) => issue === 2),
    ).toEqual([]);
  });

  await test.step("5. Ada is paused", async () => {
    await send(office, page, "PATCH", `/api/floors/web-shop/agents/${ada.id}`, {
      enabled: false,
    });
    await page.goto("/notices?floorId=web-shop");
    const notice = page.getByRole("listitem").filter({
      has: page.getByRole("button", { name: "Let the Manager choose" }),
    });
    await expect(notice).toContainText("#2", { timeout: 20_000 });
    await expect(notice).toContainText(ada.name);
    await press(notice.getByRole("link", { name: "Give to someone else" }));
    const agents = page.getByRole("list", { name: "Agents" });
    await expect(
      agents.getByRole("listitem").filter({ hasText: ada.name }),
    ).toContainText("paused");
    await press(agents.getByRole("button", { name: `Choose ${ben.name}` }));
    await expect(
      page.getByText(`#2 is given to ${ben.name}: your choice.`),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (await office.sandboxTasks()).filter(({ issue }) => issue === 2),
        { timeout: 20_000 },
      )
      .toEqual([expect.objectContaining({ agentId: ben.id })]);
    await press(
      page.getByRole("button", {
        name: phone ? "Back to the list" : "Close the panel",
      }),
    );
  });

  await test.step("4. handed over", async () => {
    await pickerOf(1);
    await press(page.getByRole("button", { name: `Choose ${cyd.name}` }));
    await expect(page.getByText(/which uses tokens/)).toBeVisible();
    await look("the hand-over");
    await press(page.getByRole("button", { name: `Give it to ${cyd.name}` }));
    await expect(
      page.getByText(`#1 is given to ${cyd.name}: your choice.`),
    ).toBeVisible();
    await expect
      .poll(async () => (await office.sandboxTasks()).at(-1), {
        timeout: 20_000,
      })
      .toMatchObject({ agentId: cyd.id, issue: 1 });
    await back();
  });

  await test.step("6. what happened to it", async () => {
    await press(
      item(page, "web-shop", 1).getByRole("link", { name: /Tidy the footer/ }),
    );
    await expect(page).toHaveURL(/issue=web-shop%3A1$/);
    const panel = page.getByRole("complementary", { name: "Tidy the footer" });
    await expect(
      panel.getByRole("heading", { name: "Tidy the footer" }),
    ).toBeFocused();
    const happened = panel.getByRole("list", { name: "What happened to #1" });
    await expect(happened).toContainText(ada.name);
    await expect(happened).toContainText(cyd.name);
    await expect(happened).toContainText("You");
    await look("an issue's panel");
    if (!phone) {
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("link", { name: "Tidy the footer" }),
      ).toBeFocused();
    }
    await back();
  });

  await test.step("8. GitHub is down", async () => {
    await office.takeGitHubDown();
    await press(page.getByRole("button", { name: "Refresh" }));
    await expect(
      page.getByText(/issues could not be read from GitHub/),
    ).toContainText("This is how they were at", { timeout: 20_000 });
    await expect(item(page, "web-shop", 1)).toContainText("Tidy the footer");
    await look("GitHub down");
  });
}

test("the eight scenarios with a keyboard alone", async ({ office, page }) => {
  test.setTimeout(240_000);
  await scenarios(office, page, {
    phone: false,
    press: async (target) => {
      await target.focus();
      await expect(target).toBeFocused();
      const box = (await target.getAttribute("type")) === "checkbox";
      await page.keyboard.press(box ? "Space" : "Enter");
    },
    look: () => Promise.resolve(),
  });
});

test.describe("on a 360 px phone", () => {
  test.use({
    viewport: { width: 360, height: 740 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });

  test("the eight scenarios fit, with targets a finger hits", async ({
    office,
    page,
  }) => {
    test.setTimeout(240_000);
    await scenarios(office, page, {
      phone: true,
      press: (target) => target.tap(),
      look: async (what) => {
        await settled(page);
        expect.soft(await overflow(page), `${what} scrolls sideways`).toBe(0);
        expect.soft(await smallTargets(page.locator("main")), what).toEqual([]);
      },
    });
  });
});

test("is linked from the pages about a Floor's work, and links to Overview", async ({
  office,
  page,
}) => {
  test.setTimeout(240_000);
  await putToWork(office, page);
  const main = page.locator("main");
  const toIssues = (path: string) =>
    main.locator(`a[href="${path}"]`).filter({ visible: true }).first();
  for (const [from, path] of [
    ["/overview", "/issues"],
    ["/notices?floorId=web-shop", "/issues?floor=web-shop"],
    ["/floors/web-shop/manager", "/issues?floor=web-shop"],
  ] as const) {
    await page.goto(from);
    await toIssues(path).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Issues" }),
      from,
    ).toBeVisible();
  }
  await main.getByRole("link", { name: "Overview" }).click();
  await expect(page).toHaveURL(/\/overview$/);
  // The Office on a phone.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  await main
    .getByRole("link", { name: /issues/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/issues/);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`is accessible (${colorScheme})`, async ({ office, page }) => {
    test.setTimeout(240_000);
    const [, ben] = await putToWork(office, page);
    await page.emulateMedia({ colorScheme });
    const named = (what: string) => `Issues, ${what} (${colorScheme})`;
    await page.goto("/issues?q=");
    await expect(groupOf(page, "Working now")).toBeVisible();
    await expectAccessible(page, named("All Floors"));
    await page.getByRole("button", { name: "New", exact: true }).click();
    await expectAccessible(page, named("New"));
    await page.keyboard.press("Escape");
    await page.goto("/issues?floor=web-shop");
    await item(page, "web-shop", 2).getByRole("checkbox").check();
    await expectAccessible(page, named("a Floor, with one ticked"));
    await item(page, "web-shop", 1)
      .getByRole("button", { name: /^Choose the Agent/ })
      .click();
    await expect(page.getByRole("list", { name: "Agents" })).toBeVisible();
    await expectAccessible(page, named("the Agent picker"));
    await page.getByRole("button", { name: `Choose ${ben.name}` }).click();
    await expectAccessible(page, named("the hand-over"));
    await page.keyboard.press("Escape");
    await page.goto("/issues?floor=web-shop&issue=web-shop:1");
    await expect(
      page.getByRole("heading", { name: "What happened" }),
    ).toBeVisible();
    await expectAccessible(page, named("the panel"));
    await page.setViewportSize({ width: 360, height: 740 });
    await expectAccessible(page, named("the panel on a phone"));
    await page.goto("/issues?floor=web-shop");
    await expect(item(page, "web-shop", 1)).toBeVisible();
    await expectAccessible(page, named("the cards on a phone"));
  });
}
